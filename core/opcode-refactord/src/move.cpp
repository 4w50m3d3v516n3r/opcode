// Move (R1, ADR-022): definitions between a header and its source.
#include "move.h"

#include "ast.h"

#include <clang/AST/Attr.h>
#include <clang/AST/DeclCXX.h>
#include <clang/AST/StmtCXX.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;

namespace {

/// A location's file key and offset (its file location; macros: none).
std::optional<std::pair<std::string, unsigned>> placeOf(const clang::SourceManager &sm, clang::SourceLocation loc) {
  if (loc.isInvalid() || loc.isMacroID())
    return std::nullopt;
  auto [fid, offset] = sm.getDecomposedLoc(loc);
  auto entry = sm.getFileEntryRefForID(fid);
  if (!entry)
    return std::nullopt;
  llvm::SmallString<256> path(entry->getName());
  sm.getFileManager().makeAbsolutePath(path);
  return std::make_pair(fileKey(path), offset);
}

/// "ns::Outer::" for a declaration context (namespaces and classes).
std::optional<std::string> qualifierOf(const clang::DeclContext *dc) {
  std::vector<std::string> parts;
  for (; dc && !dc->isTranslationUnit(); dc = dc->getParent()) {
    if (const auto *ns = llvm::dyn_cast<clang::NamespaceDecl>(dc)) {
      if (ns->isAnonymousNamespace())
        return std::nullopt;
      parts.push_back(ns->getNameAsString());
    } else if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(dc)) {
      if (!r->getIdentifier())
        return std::nullopt;
      parts.push_back(r->getNameAsString());
    } else if (llvm::isa<clang::LinkageSpecDecl>(dc)) {
      continue;
    } else {
      return std::nullopt; // a function: a local class
    }
  }
  std::string out;
  for (auto it = parts.rbegin(); it != parts.rend(); ++it)
    out += *it + "::";
  return out;
}

/// The include line for `header` in a file in `dir`: relative, with '/'.
std::string includeLine(const std::string &header, const std::string &fromFile) {
  llvm::SmallString<256> dir(fromFile);
  llvm::sys::path::remove_filename(dir);
  std::string h = header, d = dir.str().str();
  std::replace(h.begin(), h.end(), '\\', '/');
  std::replace(d.begin(), d.end(), '\\', '/');
  auto lower = [](std::string s) {
    std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return std::tolower(c); });
    return s;
  };
  std::vector<std::string> a, b;
  for (auto it = llvm::sys::path::begin(h, llvm::sys::path::Style::posix);
       it != llvm::sys::path::end(h); ++it)
    a.push_back(it->str());
  for (auto it = llvm::sys::path::begin(d, llvm::sys::path::Style::posix);
       it != llvm::sys::path::end(d); ++it)
    b.push_back(it->str());
  size_t common = 0;
  while (common < a.size() - 1 && common < b.size() && lower(a[common]) == lower(b[common]))
    ++common;
  std::string rel;
  if (common == 0) {
    rel = h; // another drive
  } else {
    for (size_t i = common; i < b.size(); ++i)
      rel += "../";
    for (size_t i = common; i < a.size(); ++i)
      rel += a[i] + (i + 1 < a.size() ? "/" : "");
  }
  return "#include \"" + rel + "\"";
}

/// Where a new #include goes: after the last #include line at the top of
/// `text` (or after `#pragma once`, or at the start).
unsigned includeInsertion(const std::string &text) {
  unsigned at = 0, pos = 0;
  while (pos < text.size()) {
    size_t nl = text.find('\n', pos);
    size_t end = nl == std::string::npos ? text.size() : nl + 1;
    llvm::StringRef line = llvm::StringRef(text).slice(pos, end).trim();
    if (line.starts_with("#include") || line.starts_with("#pragma once") || line.starts_with("#import"))
      at = static_cast<unsigned>(end);
    else if (!line.empty() && !line.starts_with("//") && !line.starts_with("#") && at)
      break;
    pos = static_cast<unsigned>(end);
  }
  return at;
}

/// Whole lines of a declaration [b, e): the ';' after it, its line break,
/// comment lines directly above, and one of two blank lines left behind.
std::pair<unsigned, unsigned> wholeLines(const std::string &t, unsigned b, unsigned e) {
  auto blank = [](char c) { return c == ' ' || c == '\t'; };
  while (e < t.size() && blank(t[e]))
    ++e;
  if (e < t.size() && t[e] == ';')
    ++e;
  unsigned lineStart = lineStartOf(t, b);
  if (!llvm::StringRef(t).slice(lineStart, b).trim().empty())
    return {b, e};
  b = lineStart;
  while (b > 0) {
    unsigned prev = lineStartOf(t, b - 1);
    if (!llvm::StringRef(t).slice(prev, b).trim().starts_with("//"))
      break;
    b = prev;
  }
  unsigned after = e;
  while (after < t.size() && blank(t[after]))
    ++after;
  if (after < t.size() && t[after] == '\r')
    ++after;
  if (after < t.size() && t[after] == '\n')
    e = after + 1;
  bool blankBefore = b == 0 || (b >= 2 && t[b - 1] == '\n' && t[b - 2] == '\n');
  if (blankBefore && e < t.size() && t[e] == '\n')
    ++e;
  else if (blankBefore && e >= t.size() && b > 0)
    --b; // at the end: the blank line before goes
  return {b, e};
}

struct Change {
  unsigned offset, length;
  std::string text;
};

std::string applyChanges(const std::string &text, std::vector<Change> cs) {
  std::sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) { return a.offset > b.offset; });
  std::string out = text;
  for (const Change &c : cs)
    out.replace(c.offset, c.length, c.text);
  return out;
}

/// What the function at the cursor looks like, from the unit of the file its
/// definition is in.
struct Definition {
  bool found = false;
  std::string refuse;
  std::string name;
  bool member = false, freeFunction = false;
  // In the definition's file (the main file):
  unsigned declBegin = 0, declEnd = 0; // the whole definition (for deleting it)
  unsigned bodyCut = 0, bodyEnd = 0;   // [cut, end): what follows the declarator
  std::vector<unsigned> inlineTokens;  // "inline" keywords to remove (offset, length 6)
  std::string outOfLine;               // the definition as written in the source
  bool otherDeclaration = false;       // declared elsewhere too
  // Moving to the header: the declaration there.
  std::string declFile;
  unsigned declOnlyBegin = 0, declOnlyEnd = 0, declInlineAt = 0; // its text, without ';'
  std::string body;                                              // the cut text (initializers and body)
  std::set<std::string> includes;                                // include lines the body needs (from the source)
  std::set<std::string> needed;                                  // the files they resolve to (keys)
};

class DefinitionFinder : public clang::ASTConsumer {
public:
  DefinitionFinder(Definition &d, unsigned cursor, bool toSource, const std::string &text, std::string target)
      : d_(d), cursor_(cursor), toSource_(toSource), text_(text), target_(std::move(target)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    // The innermost function definition in the main file around the cursor.
    struct Find : MainFileVisitor<Find> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        if (!f->doesThisDeclarationHaveABody() || f->isImplicit())
          return true;
        auto r = rangeOf(f, sm_, ctx_.getLangOpts());
        if (r && r->first <= cursor && cursor <= r->second && (!best || r->first >= bestBegin)) {
          best = f;
          bestBegin = r->first;
        }
        return true;
      }
      unsigned cursor = 0;
      const clang::FunctionDecl *best = nullptr;
      unsigned bestBegin = 0;
    } find(ctx);
    find.cursor = cursor_;
    find.TraverseAST(ctx);
    const clang::FunctionDecl *f = find.best;
    if (!f)
      return;
    d_.found = true;
    d_.name = f->getNameAsString();
    std::string &why = d_.refuse;
    const auto *method = llvm::dyn_cast<clang::CXXMethodDecl>(f);
    d_.member = method != nullptr;
    d_.freeFunction = !method;
    if (f->isTemplated() || f->getTemplatedKind() != clang::FunctionDecl::TK_NonTemplate)
      why = "templates must be defined in the header";
    else if (f->isConstexpr())
      why = "constexpr and consteval functions must be defined where they are used";
    else if (!f->isExternallyVisible())
      why = "it has internal linkage (static or in an unnamed namespace)";
    else if (f->getFriendObjectKind() != clang::Decl::FOK_None)
      why = "it is a friend defined in its class";
    else if (llvm::isa<clang::CXXTryStmt>(f->getBody()))
      why = "it has a function-try-block";
    else if (f->isDeleted() || f->isDefaulted())
      why = "it is deleted or defaulted";
    else if (method && method->getParent()->isLambda())
      why = "it is a lambda";
    if (!why.empty())
      return;
    auto whole = rangeOf(f, sm, ctx.getLangOpts());
    auto body = rangeOf(f->getBody(), sm, ctx.getLangOpts());
    if (!whole || !body) {
      why = "it is written by a macro";
      return;
    }
    d_.declBegin = whole->first;
    d_.declEnd = whole->second;
    d_.bodyEnd = body->second;
    // Where the declarator ends: before a constructor's initializers, else
    // before the body.
    unsigned cut = body->first;
    if (const auto *ctor = llvm::dyn_cast<clang::CXXConstructorDecl>(f))
      for (const clang::CXXCtorInitializer *init : ctor->inits())
        if (init->isWritten()) {
          auto at = placeOf(sm, init->getSourceLocation());
          if (!at) {
            why = "its initializers are written by a macro";
            return;
          }
          unsigned c = at->second;
          while (c > 0 && (text_[c - 1] == ' ' || text_[c - 1] == '\t' || text_[c - 1] == '\n'))
            --c;
          if (c > 0 && text_[c - 1] == ':')
            cut = std::min(cut, c - 1);
          break;
        }
    while (cut > 0 && (text_[cut - 1] == ' ' || text_[cut - 1] == '\t' || text_[cut - 1] == '\n' ||
                       text_[cut - 1] == '\r'))
      --cut;
    d_.bodyCut = cut;
    for (const clang::FunctionDecl *r : f->redecls())
      if (r != f && !r->isImplicit())
        d_.otherDeclaration = true;

    if (toSource_)
      outline(ctx, f, method);
    else
      inlineIntoHeader(ctx, f);
  }

private:
  /// The definition as written in a source file: qualified name, no default
  /// arguments, no specifiers that belong to the declaration.
  void outline(clang::ASTContext &ctx, const clang::FunctionDecl *f, const clang::CXXMethodDecl *method) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    std::string &why = d_.refuse;
    bool special = llvm::isa<clang::CXXConstructorDecl, clang::CXXDestructorDecl, clang::CXXConversionDecl>(f);
    // The text starts with the declaration; specifiers that belong to the
    // declaration only (static, virtual, explicit, inline) are dropped below.
    auto start = placeOf(sm, f->getBeginLoc());
    auto name = placeOf(sm, f->getNameInfo().getBeginLoc());
    if (!start || !name) {
      why = "its declarator is written by a macro";
      return;
    }
    std::vector<Change> cs;
    // The name, qualified by the lexical context.
    auto qualifier = qualifierOf(f->getLexicalDeclContext());
    if (!qualifier) {
      why = "it is declared in a local class or an unnamed namespace";
      return;
    }
    unsigned nameAt = name->second;
    if (auto q = f->getQualifierLoc())
      if (auto qb = placeOf(sm, q.getBeginLoc()))
        nameAt = qb->second;
    if (!qualifier->empty())
      cs.push_back({nameAt, 0, *qualifier});
    // A return type declared in the class: qualified.
    if (method && !special && f->getLexicalDeclContext() == method->getParent()) {
      clang::TypeLoc ret = f->getFunctionTypeLoc().getReturnLoc();
      struct Members : clang::RecursiveASTVisitor<Members> {
        bool VisitTypedefTypeLoc(clang::TypedefTypeLoc tl) {
          check(tl.getDecl(), tl.getQualifierLoc(), tl.getNameLoc());
          return true;
        }
        bool VisitTagTypeLoc(clang::TagTypeLoc tl) {
          check(tl.getDecl(), tl.getQualifierLoc(), tl.getNameLoc());
          return true;
        }
        void check(const clang::NamedDecl *d, clang::NestedNameSpecifierLoc q, clang::SourceLocation at) {
          if (q)
            return;
          for (const clang::DeclContext *c = d->getDeclContext(); c; c = c->getParent())
            if (c == cls) {
              locations.push_back(at);
              return;
            }
        }
        const clang::DeclContext *cls = nullptr;
        std::vector<clang::SourceLocation> locations;
      } members;
      members.cls = method->getParent();
      members.TraverseTypeLoc(ret);
      std::string classQualifier = *qualifierOf(method->getParent()); // ends with "Class::"
      for (clang::SourceLocation at : members.locations) {
        auto p = placeOf(sm, at);
        if (!p) {
          why = "its return type is written by a macro";
          return;
        }
        cs.push_back({p->second, 0, classQualifier});
      }
    }
    // Default arguments stay in the declaration.
    for (const clang::ParmVarDecl *p : f->parameters()) {
      if (!p->hasDefaultArg() || p->hasInheritedDefaultArg() || p->hasUninstantiatedDefaultArg())
        continue;
      auto e = spanOf(p->getDefaultArg(), ctx);
      auto db = placeOf(sm, p->getDefaultArgRange().getBegin());
      if (!e || !db) {
        why = "a default argument is written by a macro";
        return;
      }
      unsigned b = db->second;
      while (b > 0 && text_[b - 1] != '=')
        --b;
      if (b == 0) {
        why = "a default argument could not be read";
        return;
      }
      --b; // the '='
      while (b > 0 && (text_[b - 1] == ' ' || text_[b - 1] == '\t'))
        --b;
      cs.push_back({b, e->end - b, ""});
    }
    // override / final.
    for (const clang::Attr *a : f->attrs())
      if (llvm::isa<clang::OverrideAttr, clang::FinalAttr>(a))
        if (auto p = placeOf(sm, a->getLocation())) {
          unsigned b = p->second, e = b;
          while (e < text_.size() && (std::isalnum(static_cast<unsigned char>(text_[e])) || text_[e] == '_'))
            ++e;
          while (b > 0 && (text_[b - 1] == ' ' || text_[b - 1] == '\t'))
            --b;
          cs.push_back({b, e - b, ""});
        }
    // The specifiers before the name: dropped from the definition; inline
    // also from what stays in the header.
    unsigned from = start->second;
    {
      const char *begin = text_.data();
      clang::Lexer lex(clang::SourceLocation(), ctx.getLangOpts(), begin, begin + from, begin + text_.size());
      clang::Token tok;
      auto offsetOf = [&] { return static_cast<unsigned>(lex.getBufferLocation() - begin) - tok.getLength(); };
      for (;;) {
        lex.LexFromRawLexer(tok);
        unsigned at = offsetOf();
        if (tok.is(clang::tok::eof) || at >= nameAt)
          break;
        if (!tok.is(clang::tok::raw_identifier))
          continue;
        llvm::StringRef word = tok.getRawIdentifier();
        if (word != "static" && word != "virtual" && word != "explicit" && word != "inline")
          continue;
        if (word == "inline")
          d_.inlineTokens.push_back(at);
        unsigned end = at + tok.getLength();
        if (word == "explicit") {
          // explicit(condition): up to the matching ')'.
          clang::Lexer peek(clang::SourceLocation(), ctx.getLangOpts(), begin, begin + end, begin + text_.size());
          clang::Token next;
          peek.LexFromRawLexer(next);
          if (next.is(clang::tok::l_paren)) {
            int depth = 1;
            while (depth > 0) {
              peek.LexFromRawLexer(next);
              if (next.is(clang::tok::eof)) {
                why = "its explicit specifier could not be read";
                return;
              }
              depth += next.is(clang::tok::l_paren) ? 1 : next.is(clang::tok::r_paren) ? -1 : 0;
            }
            end = static_cast<unsigned>(peek.getBufferLocation() - begin);
          }
        }
        while (end < text_.size() && (text_[end] == ' ' || text_[end] == '\t' || text_[end] == '\n' || text_[end] == '\r'))
          ++end;
        cs.push_back({at, end - at, ""});
      }
    }
    // The out-of-line text: [declaration start, body end) with the changes.
    std::vector<Change> local;
    for (const Change &c : cs) {
      if (c.offset < from || c.offset + c.length > d_.bodyEnd) {
        why = "its declaration could not be rewritten";
        return;
      }
      local.push_back({c.offset - from, c.length, c.text});
    }
    d_.outOfLine = applyChanges(text_.substr(from, d_.bodyEnd - from), local);
  }

  /// Moving a source's definition into its header: the header's declaration,
  /// and the includes the body needs.
  void inlineIntoHeader(clang::ASTContext &ctx, const clang::FunctionDecl *f) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    std::string &why = d_.refuse;
    const clang::FunctionDecl *decl = nullptr;
    int inTarget = 0;
    for (const clang::FunctionDecl *r : f->redecls()) {
      if (r == f || r->isImplicit())
        continue;
      auto p = placeOf(sm, r->getLocation());
      if (p && p->first == fileKey(target_)) {
        decl = r;
        ++inTarget;
      }
    }
    if (!decl) {
      why = "it is not declared in " + llvm::sys::path::filename(target_).str() +
            " (move it with Move to File, which also declares it)";
      return;
    }
    if (inTarget > 1) {
      why = "it is declared more than once in " + llvm::sys::path::filename(target_).str();
      return;
    }
    auto span = spanOf(decl, ctx);
    if (!span) {
      why = "its declaration is written by a macro";
      return;
    }
    d_.declFile = span->file;
    d_.declOnlyBegin = span->begin;
    d_.declOnlyEnd = span->end;
    if (!llvm::isa<clang::CXXMethodDecl>(f)) {
      auto at = placeOf(sm, decl->getTypeSpecStartLoc());
      if (!at || at->first != span->file) {
        why = "its declaration is written by a macro";
        return;
      }
      d_.declInlineAt = at->second;
    }
    d_.body = text_.substr(d_.bodyCut, d_.bodyEnd - d_.bodyCut);
    // The includes the body (and its initializers) need: the main file's
    // #include through which each named declaration is reached.
    struct Names : clang::RecursiveASTVisitor<Names> {
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        add(r->getDecl());
        return true;
      }
      bool VisitMemberExpr(clang::MemberExpr *m) {
        add(m->getMemberDecl());
        return true;
      }
      bool VisitTypeLoc(clang::TypeLoc tl) {
        if (const clang::Type *t = tl.getTypePtr())
          if (const auto *tag = t->getAsTagDecl())
            add(tag);
        if (auto td = tl.getAs<clang::TypedefTypeLoc>())
          add(td.getDecl());
        return true;
      }
      bool VisitCXXConstructExpr(clang::CXXConstructExpr *c) {
        add(c->getConstructor());
        return true;
      }
      void add(const clang::Decl *d) {
        if (d)
          decls.insert(d);
      }
      std::set<const clang::Decl *> decls;
    } names;
    names.TraverseStmt(const_cast<clang::Stmt *>(f->getBody()));
    if (const auto *ctor = llvm::dyn_cast<clang::CXXConstructorDecl>(f))
      for (const clang::CXXCtorInitializer *init : ctor->inits())
        if (init->isWritten())
          names.TraverseStmt(init->getInit());
    clang::FileID main = sm.getMainFileID();
    for (const clang::Decl *d : names.decls) {
      clang::SourceLocation loc = sm.getFileLoc(d->getLocation());
      if (loc.isInvalid())
        continue;
      clang::FileID fid = sm.getFileID(loc);
      if (fid == main)
        continue;
      // Up the include stack to the main file's directive.
      clang::FileID top = fid;
      for (;;) {
        clang::SourceLocation inc = sm.getIncludeLoc(top);
        if (inc.isInvalid())
          break;
        clang::FileID parent = sm.getFileID(inc);
        if (parent == main) {
          unsigned at = sm.getFileOffset(inc);
          unsigned ls = lineStartOf(text_, at);
          size_t le = text_.find('\n', at);
          std::string line = llvm::StringRef(text_).slice(ls, le == std::string::npos ? text_.size() : le).trim().str();
          auto entry = sm.getFileEntryRefForID(top);
          if (llvm::StringRef(line).starts_with("#include") && entry) {
            llvm::SmallString<256> path(entry->getName());
            sm.getFileManager().makeAbsolutePath(path);
            llvm::sys::path::remove_dots(path, true);
            // A quoted include is respelled for the header's folder.
            if (line.find('"') != std::string::npos)
              line = includeLine(path.str().str(), target_);
            d_.includes.insert(line);
            d_.needed.insert(fileKey(path));
          }
          break;
        }
        top = parent;
      }
    }
  }

  Definition &d_;
  unsigned cursor_;
  bool toSource_;
  const std::string &text_;
  std::string target_;
};

/// The files a unit includes (keys), and its errors.
class Includes : public clang::ASTConsumer {
public:
  explicit Includes(std::set<std::string> &files) : files_(files) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    for (auto it = sm.fileinfo_begin(); it != sm.fileinfo_end(); ++it) {
      llvm::SmallString<256> path(it->first.getName());
      sm.getFileManager().makeAbsolutePath(path);
      files_.insert(fileKey(path));
    }
  }

private:
  std::set<std::string> &files_;
};

/// An idle consumer: parse for errors only.
class Parse : public clang::ASTConsumer {};

} // namespace

llvm::Expected<json::Value> planMoveDefinition(Engine &engine, const json::Object &params,
                                               const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  std::string target = params.getString("target").value_or("").str();
  std::string to = params.getString("to").value_or("").str();
  auto offset = params.getInteger("offset");
  if (file.empty() || target.empty() || !offset || (to != "source" && to != "header"))
    return fail("move/definition needs file, offset, target and to (source or header)");
  bool toSource = to == "source";
  std::vector<Overlay> overlays = parseOverlays(params);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto tasks = tasksFor(engine, params, fallback);
  if (!tasks)
    return tasks.takeError();
  std::string text = fileText(overlays, file);
  bool exists = std::any_of(overlays.begin(), overlays.end(),
                            [&](const Overlay &o) { return fileKey(o.path) == fileKey(target); }) ||
                llvm::sys::fs::exists(target);
  if (!toSource && !exists)
    return fail(llvm::sys::path::filename(target).str() + " does not exist");
  std::string targetText = exists ? fileText(overlays, target) : std::string();

  // The definition, from each configuration (the first that has it counts).
  std::vector<Definition> defs(tasks->size());
  std::vector<std::vector<Error>> errorsBefore(tasks->size());
  for (size_t i = 0; i < tasks->size() && !cancelled; ++i)
    errorsBefore[i] = run((*tasks)[i], file, overlays, [&] {
      return std::make_unique<DefinitionFinder>(defs[i], static_cast<unsigned>(*offset), toSource, text, target);
    });
  if (cancelled)
    return fail("cancelled");
  const Definition *d = nullptr;
  for (const auto &x : defs) {
    if (x.found && !x.refuse.empty())
      return fail("Cannot move '" + x.name + "' to the " + to + ": " + x.refuse + ".");
    if (x.found && !d)
      d = &x;
  }
  if (!d)
    return fail("Place the cursor in a function definition to move it.");

  std::map<std::string, std::vector<Change>> changes; // file → changes
  std::map<std::string, std::string> paths{{fileKey(file), file}, {fileKey(target), target}};
  std::string fileKey_ = fileKey(file), targetKey = fileKey(target);
  std::set<std::string> created;
  if (toSource) {
    // The header keeps a declaration (or nothing, when declared elsewhere).
    if (d->otherDeclaration) {
      auto [b, e] = wholeLines(text, d->declBegin, d->declEnd);
      changes[fileKey_].push_back({b, e - b, ""});
    } else {
      changes[fileKey_].push_back({d->bodyCut, d->bodyEnd - d->bodyCut, ";"});
      for (unsigned at : d->inlineTokens) {
        unsigned e = at + 6;
        while (e < text.size() && (text[e] == ' ' || text[e] == '\t'))
          ++e;
        changes[fileKey_].push_back({at, e - at, ""});
      }
    }
    // The source gets the definition (and includes the header).
    std::string add;
    std::string include = includeLine(file, target);
    bool includes = targetText.find(include.substr(9)) != std::string::npos; // the "name" part
    if (!exists) {
      created.insert(targetKey);
      add = include + "\n\n" + d->outOfLine + "\n";
      changes[targetKey].push_back({0, 0, add});
    } else {
      if (!includes)
        changes[targetKey].push_back({includeInsertion(targetText), 0, include + "\n"});
      std::string sep = targetText.empty() || targetText.back() == '\n' ? "" : "\n";
      if (!targetText.empty())
        sep += "\n";
      changes[targetKey].push_back(
          {static_cast<unsigned>(targetText.size()), 0, sep + d->outOfLine + "\n"});
    }
  } else {
    // The header's declaration gets the body; the source loses it.
    const std::string &h = targetText;
    std::string decl = h.substr(d->declOnlyBegin, d->declOnlyEnd - d->declOnlyBegin);
    changes[targetKey].push_back({d->declOnlyEnd, 0, " " + llvm::StringRef(d->body).ltrim().str()});
    // The ';' after the declaration goes.
    unsigned semi = d->declOnlyEnd;
    while (semi < h.size() && (h[semi] == ' ' || h[semi] == '\t'))
      ++semi;
    if (semi < h.size() && h[semi] == ';')
      changes[targetKey].push_back({semi, 1, ""});
    if (d->freeFunction)
      changes[targetKey].push_back({d->declInlineAt, 0, "inline "});
    // Includes the body needs that the header does not have.
    std::set<std::string> has;
    for (size_t i = 0; i < tasks->size(); ++i) {
      run((*tasks)[i], target, overlays, [&] { return std::make_unique<Includes>(has); });
      break;
    }
    std::string adds;
    for (const auto &line : d->includes)
      if (h.find(line) == std::string::npos) {
        bool reached = false;
        for (const auto &k : d->needed)
          if (has.count(k) && line.find(llvm::sys::path::filename(k).str()) != std::string::npos)
            reached = true;
        if (!reached)
          adds += line + "\n";
      }
    if (!adds.empty())
      changes[targetKey].push_back({includeInsertion(h), 0, adds});
    auto [b, e] = wholeLines(text, d->declBegin, d->declEnd);
    changes[fileKey_].push_back({b, e - b, ""});
  }

  // Apply and check: the two files and the candidates, in every configuration.
  std::vector<Overlay> after = overlays;
  json::Array edits, creates;
  for (auto &[key, cs] : changes) {
    const std::string &base = key == fileKey_ ? text : targetText;
    std::sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) { return a.offset < b.offset; });
    for (const Change &c : cs)
      edits.push_back(json::Object{{"path", paths[key]},
                                   {"offset", static_cast<int64_t>(c.offset)},
                                   {"length", static_cast<int64_t>(c.length)},
                                   {"newText", c.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    std::string out = applyChanges(base, cs);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({paths[key], out});
  }
  for (const auto &k : created)
    creates.push_back(paths[k]);

  std::vector<std::string> checkFiles{file, target};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString())
        if (std::none_of(checkFiles.begin(), checkFiles.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*f); }))
          checkFiles.push_back(f->str());
  json::Array notes, parses;
  std::set<std::string> reported;
  for (const Task &t : *tasks) {
    for (const auto &f : checkFiles) {
      if (cancelled)
        return fail("cancelled");
      bool isNew = created.count(fileKey(f)) > 0;
      std::vector<Error> before =
          isNew ? std::vector<Error>{} : run(t, f, overlays, [] { return std::make_unique<Parse>(); });
      std::vector<Error> now = run(t, f, after, [] { return std::make_unique<Parse>(); });
      parses.push_back(json::Object{{"config", t.config}, {"file", f}, {"ok", true},
                                    {"errors", static_cast<int64_t>(before.size())}});
      std::multiset<std::pair<std::string, std::string>> old;
      for (const auto &[ef, line, msg] : before)
        old.insert({ef, msg});
      for (const auto &[ef, line, msg] : now) {
        auto found = old.find({ef, msg});
        if (found != old.end()) {
          old.erase(found);
          continue;
        }
        std::string where = llvm::sys::path::filename(ef).str() + ":" + std::to_string(line) + ": " + msg;
        if (reported.insert(where).second)
          notes.push_back(note("newError", "warning", "After moving: " + where, ef));
      }
    }
  }
  if (!reported.empty())
    notes.push_back(note("compile", "blocker", "The moved code does not compile (" + *reported.begin() + ").", file));
  json::Array declarations{file};
  return json::Object{
      {"symbol", json::Object{{"name", d->name}, {"newName", ""}, {"kind", "function"},
                              {"declarations", std::move(declarations)}}},
      {"edits", std::move(edits)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
      {"creates", std::move(creates)},
  };
}

} // namespace opcode
