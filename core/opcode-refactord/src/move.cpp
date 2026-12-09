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
#include <optional>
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

enum class Mode {
  ToSource, // the definition goes to the source; the header keeps a declaration
  ToHeader, // the header's declaration gets the source's definition
  Declare,  // a new header declares the source's function
};

/// A function definition in the main file, analysed for a move.
struct Definition {
  std::string refuse; // why it cannot move (shown)
  bool skip = false;  // all-mode: nothing to do, nothing to say
  std::string name;
  bool member = false, freeFunction = false;
  unsigned declBegin = 0, declEnd = 0; // the whole definition (for deleting it)
  unsigned bodyCut = 0, bodyEnd = 0;   // [cut, end): what follows the declarator
  std::vector<unsigned> inlineTokens;  // "inline" keywords to remove (offset, length 6)
  std::string outOfLine;               // ToSource: the definition as written in the source
  bool otherDeclaration = false;       // declared elsewhere too
  // ToHeader: the declaration in the header.
  unsigned declOnlyBegin = 0, declOnlyEnd = 0, declInlineAt = 0; // its text, without ';'
  std::string body;                                              // the cut text (initializers and body)
  std::set<std::string> includes;                                // include lines the moved text needs
  std::set<std::string> needed;                                  // the files they resolve to (keys)
  // Declare: the declaration for the new header.
  std::string declaration;             // without ';'
  std::vector<std::string> namespaces; // outermost first: "namespace a", "inline namespace b"
  bool externC = false;
  std::vector<Change> sourceChanges; // default arguments leave the definition
};

/// The declarations a part of the AST names.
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
};

/// The main file's #include lines through which `decls` are reached (quoted
/// ones respelled for `target`'s folder), and the files they name. Names of
/// declarations in the main file itself go to `local`.
void reachingIncludes(const clang::SourceManager &sm, const std::set<const clang::Decl *> &decls,
                      const std::string &text, const std::string &target, Definition &d,
                      std::vector<std::string> *local) {
  clang::FileID main = sm.getMainFileID();
  for (const clang::Decl *decl : decls) {
    clang::SourceLocation loc = sm.getFileLoc(decl->getLocation());
    if (loc.isInvalid())
      continue;
    clang::FileID fid = sm.getFileID(loc);
    if (fid == main) {
      if (local)
        if (const auto *n = llvm::dyn_cast<clang::NamedDecl>(decl))
          local->push_back(n->getNameAsString());
      continue;
    }
    // Up the include stack to the main file's directive.
    clang::FileID top = fid;
    for (;;) {
      clang::SourceLocation inc = sm.getIncludeLoc(top);
      if (inc.isInvalid())
        break;
      clang::FileID parent = sm.getFileID(inc);
      if (parent == main) {
        unsigned at = sm.getFileOffset(inc);
        unsigned ls = lineStartOf(text, at);
        size_t le = text.find('\n', at);
        std::string line = llvm::StringRef(text).slice(ls, le == std::string::npos ? text.size() : le).trim().str();
        auto entry = sm.getFileEntryRefForID(top);
        if (llvm::StringRef(line).starts_with("#include") && entry) {
          llvm::SmallString<256> path(entry->getName());
          sm.getFileManager().makeAbsolutePath(path);
          llvm::sys::path::remove_dots(path, true);
          if (line.find('"') != std::string::npos)
            line = includeLine(path.str().str(), target);
          d.includes.insert(line);
          d.needed.insert(fileKey(path));
        }
        break;
      }
      top = parent;
    }
  }
}

/// Changes that remove f's default arguments from `text` (the main file).
bool defaultArguments(clang::ASTContext &ctx, const clang::FunctionDecl *f, const std::string &text,
                      std::vector<Change> &cs, std::string &why) {
  const clang::SourceManager &sm = ctx.getSourceManager();
  for (const clang::ParmVarDecl *p : f->parameters()) {
    if (!p->hasDefaultArg() || p->hasInheritedDefaultArg() || p->hasUninstantiatedDefaultArg())
      continue;
    auto e = spanOf(p->getDefaultArg(), ctx);
    auto db = placeOf(sm, p->getDefaultArgRange().getBegin());
    if (!e || !db) {
      why = "a default argument is written by a macro";
      return false;
    }
    unsigned b = db->second;
    while (b > 0 && text[b - 1] != '=')
      --b;
    if (b == 0) {
      why = "a default argument could not be read";
      return false;
    }
    --b; // the '='
    while (b > 0 && (text[b - 1] == ' ' || text[b - 1] == '\t'))
      --b;
    cs.push_back({b, e->end - b, ""});
  }
  return true;
}

/// Function definitions of the main file: the one around the cursor, or
/// (without a cursor) every one at namespace or class scope.
class DefinitionFinder : public clang::ASTConsumer {
public:
  DefinitionFinder(std::vector<Definition> &out, std::optional<unsigned> cursor, Mode mode, const std::string &text,
                   std::string target)
      : out_(out), cursor_(cursor), mode_(mode), text_(text), target_(std::move(target)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct Find : MainFileVisitor<Find> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        if (!f->doesThisDeclarationHaveABody() || f->isImplicit())
          return true;
        auto r = rangeOf(f, sm_, ctx_.getLangOpts());
        if (!cursor) {
          // Every definition, except those inside functions (lambdas, local classes).
          if (!f->getParentFunctionOrMethod())
            all.push_back(f);
          return true;
        }
        if (r && r->first <= *cursor && *cursor <= r->second && (all.empty() || r->first >= bestBegin)) {
          all.assign(1, f);
          bestBegin = r->first;
        }
        return true;
      }
      std::optional<unsigned> cursor;
      std::vector<const clang::FunctionDecl *> all;
      unsigned bestBegin = 0;
    } find(ctx);
    find.cursor = cursor_;
    find.TraverseAST(ctx);
    for (const clang::FunctionDecl *f : find.all) {
      out_.emplace_back();
      analyze(ctx, f, out_.back());
    }
  }

private:
  void analyze(clang::ASTContext &ctx, const clang::FunctionDecl *f, Definition &d) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    d.name = f->getNameAsString();
    std::string &why = d.refuse;
    const auto *method = llvm::dyn_cast<clang::CXXMethodDecl>(f);
    d.member = method != nullptr;
    d.freeFunction = !method;
    if (mode_ == Mode::Declare) {
      // Only what a header can declare and nothing declares yet.
      bool declaredElsewhere = false;
      for (const clang::FunctionDecl *r : f->redecls())
        if (r != f && !sm.isInMainFile(sm.getFileLoc(r->getLocation())))
          declaredElsewhere = true;
      if (method || declaredElsewhere || !f->isExternallyVisible() || f->isMain() || f->isInlineSpecified() ||
          f->isConstexpr() || f->isTemplated() || f->getTemplatedKind() != clang::FunctionDecl::TK_NonTemplate) {
        d.skip = true;
        return;
      }
    } else if (f->isTemplated() || f->getTemplatedKind() != clang::FunctionDecl::TK_NonTemplate)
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
    d.declBegin = whole->first;
    d.declEnd = whole->second;
    d.bodyEnd = body->second;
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
    d.bodyCut = cut;
    for (const clang::FunctionDecl *r : f->redecls())
      if (r != f && !r->isImplicit())
        d.otherDeclaration = true;

    switch (mode_) {
    case Mode::ToSource:
      outline(ctx, f, d);
      break;
    case Mode::ToHeader:
      inlineIntoHeader(ctx, f, d);
      break;
    case Mode::Declare:
      declare(ctx, f, d);
      break;
    }
  }

  /// The definition as written in a source file: qualified name, no default
  /// arguments, no specifiers that belong to the declaration.
  void outline(clang::ASTContext &ctx, const clang::FunctionDecl *f, Definition &d) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    std::string &why = d.refuse;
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
    // A return type declared in an enclosing class or namespace: qualified
    // (it comes before the qualified name).
    if (!special && !qualifier->empty()) {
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
        void check(const clang::NamedDecl *n, clang::NestedNameSpecifierLoc q, clang::SourceLocation at) {
          if (q)
            return;
          const clang::DeclContext *home = n->getDeclContext()->getRedeclContext();
          if (home->isTranslationUnit())
            return;
          for (const clang::DeclContext *c = scope; c && !c->isTranslationUnit(); c = c->getParent())
            if (c->getRedeclContext()->Equals(home)) {
              found.push_back({at, home});
              return;
            }
        }
        const clang::DeclContext *scope = nullptr;
        std::vector<std::pair<clang::SourceLocation, const clang::DeclContext *>> found;
      } members;
      members.scope = f->getLexicalDeclContext();
      members.TraverseTypeLoc(ret);
      for (const auto &[at, home] : members.found) {
        auto p = placeOf(sm, at);
        auto q = qualifierOf(home);
        if (!p || !q) {
          why = "its return type is written by a macro";
          return;
        }
        cs.push_back({p->second, 0, *q});
      }
    }
    // Default arguments stay in the declaration.
    if (!defaultArguments(ctx, f, text_, cs, why))
      return;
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
      for (;;) {
        lex.LexFromRawLexer(tok);
        unsigned at = static_cast<unsigned>(lex.getBufferLocation() - begin) - tok.getLength();
        if (tok.is(clang::tok::eof) || at >= nameAt)
          break;
        if (!tok.is(clang::tok::raw_identifier))
          continue;
        llvm::StringRef word = tok.getRawIdentifier();
        if (word != "static" && word != "virtual" && word != "explicit" && word != "inline")
          continue;
        if (word == "inline")
          d.inlineTokens.push_back(at);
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
        while (end < text_.size() &&
               (text_[end] == ' ' || text_[end] == '\t' || text_[end] == '\n' || text_[end] == '\r'))
          ++end;
        cs.push_back({at, end - at, ""});
      }
    }
    // The out-of-line text: [declaration start, body end) with the changes.
    std::vector<Change> local;
    for (const Change &c : cs) {
      if (c.offset < from || c.offset + c.length > d.bodyEnd) {
        why = "its declaration could not be rewritten";
        return;
      }
      local.push_back({c.offset - from, c.length, c.text});
    }
    d.outOfLine = applyChanges(text_.substr(from, d.bodyEnd - from), local);
  }

  /// Moving a source's definition into its header: the header's declaration,
  /// and the includes the body needs.
  void inlineIntoHeader(clang::ASTContext &ctx, const clang::FunctionDecl *f, Definition &d) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    std::string &why = d.refuse;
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
    d.declOnlyBegin = span->begin;
    d.declOnlyEnd = span->end;
    if (!llvm::isa<clang::CXXMethodDecl>(f)) {
      auto at = placeOf(sm, decl->getTypeSpecStartLoc());
      if (!at || at->first != span->file) {
        why = "its declaration is written by a macro";
        return;
      }
      d.declInlineAt = at->second;
    }
    d.body = text_.substr(d.bodyCut, d.bodyEnd - d.bodyCut);
    // The includes the body (and its initializers) need.
    Names names;
    names.TraverseStmt(const_cast<clang::Stmt *>(f->getBody()));
    if (const auto *ctor = llvm::dyn_cast<clang::CXXConstructorDecl>(f))
      for (const clang::CXXCtorInitializer *init : ctor->inits())
        if (init->isWritten())
          names.TraverseStmt(init->getInit());
    reachingIncludes(sm, names.decls, text_, target_, d, nullptr);
  }

  /// A declaration of a source's function for a new header: its namespaces,
  /// the includes its signature needs; its default arguments move there.
  void declare(clang::ASTContext &ctx, const clang::FunctionDecl *f, Definition &d) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    std::string &why = d.refuse;
    for (const clang::DeclContext *dc = f->getDeclContext(); !dc->isTranslationUnit(); dc = dc->getParent()) {
      if (const auto *ns = llvm::dyn_cast<clang::NamespaceDecl>(dc)) {
        if (ns->isAnonymousNamespace()) {
          d.skip = true;
          return;
        }
        d.namespaces.insert(d.namespaces.begin(),
                            (ns->isInline() ? "inline namespace " : "namespace ") + ns->getNameAsString());
      } else if (const auto *ls = llvm::dyn_cast<clang::LinkageSpecDecl>(dc)) {
        if (ctx.getLangOpts().CPlusPlus && ls->getLanguage() == clang::LinkageSpecLanguageIDs::C)
          d.externC = true;
      } else {
        d.skip = true;
        return;
      }
    }
    d.declaration = llvm::StringRef(text_).slice(d.declBegin, d.bodyCut).str();
    if (!defaultArguments(ctx, f, text_, d.sourceChanges, why))
      return;
    Names names;
    if (const clang::TypeSourceInfo *tsi = f->getTypeSourceInfo())
      names.TraverseTypeLoc(tsi->getTypeLoc());
    std::vector<std::string> local;
    reachingIncludes(sm, names.decls, text_, target_, d, &local);
    if (!local.empty())
      why = "its declaration uses " + local.front() + ", which is declared in the source";
  }

  std::vector<Definition> &out_;
  std::optional<unsigned> cursor_;
  Mode mode_;
  const std::string &text_;
  std::string target_;
};

/// The files a unit includes (keys).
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

/// The edits of a move, file by file.
struct Plan {
  std::map<std::string, std::vector<Change>> changes; // file key → changes
  std::map<std::string, std::string> paths, texts;    // file key → path, text before
  std::set<std::string> created;
  json::Array notes;

  void file(const std::string &path, const std::string &text) {
    paths[fileKey(path)] = path;
    texts[fileKey(path)] = text;
  }
  void add(const std::string &path, Change c) { changes[fileKey(path)].push_back(std::move(c)); }
};

/// Whether `path` exists, in the overlays or on disk.
bool existing(const std::vector<Overlay> &overlays, const std::string &path) {
  return std::any_of(overlays.begin(), overlays.end(), [&](const Overlay &o) { return fileKey(o.path) == fileKey(path); }) ||
         llvm::sys::fs::exists(path);
}

/// Function definitions of `file`: at the cursor, or all; those of every
/// configuration, a refusal in any of them winning.
std::vector<Definition> definitions(const std::vector<Task> &tasks, const std::string &file,
                                    const std::vector<Overlay> &overlays, const std::string &text,
                                    std::optional<unsigned> cursor, Mode mode, const std::string &target,
                                    const std::atomic<bool> &cancelled) {
  std::map<unsigned, Definition> byBegin;
  std::vector<unsigned> order;
  for (const Task &t : tasks) {
    if (cancelled)
      break;
    std::vector<Definition> found;
    run(t, file, overlays, [&] { return std::make_unique<DefinitionFinder>(found, cursor, mode, text, target); });
    for (Definition &d : found) {
      auto it = byBegin.find(d.declBegin);
      if (it == byBegin.end()) {
        order.push_back(d.declBegin);
        byBegin.emplace(d.declBegin, std::move(d));
      } else if (!d.refuse.empty() && it->second.refuse.empty()) {
        it->second = std::move(d);
      }
    }
    if (cursor && !found.empty())
      break; // the one at the cursor: the first configuration that has it
  }
  std::vector<Definition> out;
  for (unsigned b : order)
    out.push_back(std::move(byBegin[b]));
  return out;
}

/// Definitions from a header into its source: the header keeps declarations
/// (or nothing, when declared elsewhere too); the source includes the header
/// and gets the definitions at its end (created when missing).
void outlineInto(Plan &p, const std::string &header, const std::string &source, bool exists,
                 const std::vector<const Definition *> &ds) {
  const std::string &text = p.texts[fileKey(header)];
  const std::string &target = p.texts[fileKey(source)];
  std::string defs;
  for (const Definition *d : ds) {
    if (d->otherDeclaration) {
      auto [b, e] = wholeLines(text, d->declBegin, d->declEnd);
      p.add(header, {b, e - b, ""});
    } else {
      p.add(header, {d->bodyCut, d->bodyEnd - d->bodyCut, ";"});
      for (unsigned at : d->inlineTokens) {
        unsigned e = at + 6;
        while (e < text.size() && (text[e] == ' ' || text[e] == '\t'))
          ++e;
        p.add(header, {at, e - at, ""});
      }
    }
    defs += (defs.empty() ? "" : "\n\n") + d->outOfLine;
  }
  std::string include = includeLine(header, source);
  if (!exists || llvm::StringRef(target).trim().empty()) {
    if (!exists)
      p.created.insert(fileKey(source));
    p.add(source, {0, static_cast<unsigned>(target.size()),
                   include + "\n" + (defs.empty() ? "" : "\n" + defs + "\n")});
    return;
  }
  if (target.find(include.substr(9)) == std::string::npos) // the "name" part
    p.add(source, {includeInsertion(target), 0, include + "\n"});
  if (!defs.empty()) {
    std::string sep = target.back() == '\n' ? "\n" : "\n\n";
    p.add(source, {static_cast<unsigned>(target.size()), 0, sep + defs + "\n"});
  }
}

/// The plan's result: the edits, and every file and candidate parsed again
/// in every configuration (new errors: a compile blocker).
llvm::Expected<json::Value> finish(Plan &p, const std::vector<Task> &tasks, const std::vector<Overlay> &overlays,
                                   const json::Object &params, std::vector<std::string> checkFiles,
                                   const std::string &symbol, const std::string &kind,
                                   const std::atomic<bool> &cancelled) {
  std::vector<Overlay> after = overlays;
  json::Array edits, creates;
  for (auto &[key, cs] : p.changes) {
    std::sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) { return a.offset < b.offset; });
    for (const Change &c : cs)
      edits.push_back(json::Object{{"path", p.paths[key]},
                                   {"offset", static_cast<int64_t>(c.offset)},
                                   {"length", static_cast<int64_t>(c.length)},
                                   {"newText", c.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    std::string out = applyChanges(p.texts[key], cs);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({p.paths[key], out});
  }
  for (const auto &k : p.created)
    creates.push_back(p.paths[k]);

  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString())
        if (std::none_of(checkFiles.begin(), checkFiles.end(),
                         [&](const std::string &x) { return fileKey(x) == fileKey(*f); }))
          checkFiles.push_back(f->str());
  json::Array parses;
  std::set<std::string> reported;
  for (const Task &t : tasks) {
    for (const auto &f : checkFiles) {
      if (cancelled)
        return llvm::createStringError("cancelled");
      bool isNew = p.created.count(fileKey(f)) > 0;
      std::vector<Error> before =
          isNew ? std::vector<Error>{} : run(t, f, overlays, [] { return std::make_unique<Parse>(); });
      std::vector<Error> now = run(t, f, after, [] { return std::make_unique<Parse>(); });
      parses.push_back(json::Object{
          {"config", t.config}, {"file", f}, {"ok", true}, {"errors", static_cast<int64_t>(before.size())}});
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
          p.notes.push_back(note("newError", "warning", "After moving: " + where, ef));
      }
    }
  }
  if (!reported.empty())
    p.notes.push_back(
        note("compile", "blocker", "The moved code does not compile (" + *reported.begin() + ").", checkFiles[0]));
  json::Array declarations{checkFiles[0]};
  return json::Object{
      {"symbol", json::Object{{"name", symbol}, {"newName", ""}, {"kind", kind},
                              {"declarations", std::move(declarations)}}},
      {"edits", std::move(edits)},
      {"notes", std::move(p.notes)},
      {"parses", std::move(parses)},
      {"creates", std::move(creates)},
  };
}

/// Where a source includes its own header: before its first #include, else
/// after the comments it starts with.
unsigned ownIncludeAt(const std::string &text) {
  unsigned pos = 0;
  while (pos < text.size()) {
    size_t nl = text.find('\n', pos);
    size_t end = nl == std::string::npos ? text.size() : nl + 1;
    llvm::StringRef line = llvm::StringRef(text).slice(pos, end).trim();
    if (!line.empty() && !line.starts_with("//"))
      return pos;
    pos = static_cast<unsigned>(end);
  }
  return pos;
}

bool isHeader(const std::string &path) {
  std::string ext = llvm::sys::path::extension(path).lower();
  return ext == ".h" || ext == ".hpp" || ext == ".hh" || ext == ".hxx" || ext == ".inl";
}

/// A note naming the functions that stay, with the reasons.
void stays(Plan &p, const std::vector<Definition> &ds, const std::string &where, const std::string &file) {
  std::string list;
  for (const Definition &d : ds)
    if (!d.skip && !d.refuse.empty())
      list += (list.empty() ? "" : "; ") + d.name + " (" + d.refuse + ")";
  if (!list.empty())
    p.notes.push_back(note("notMoved", "warning", "Stays " + where + ": " + list + ".", file));
}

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
  bool exists = existing(overlays, target);
  if (!toSource && !exists)
    return fail(llvm::sys::path::filename(target).str() + " does not exist");
  std::string targetText = exists ? fileText(overlays, target) : std::string();

  std::vector<Definition> found = definitions(*tasks, file, overlays, text, static_cast<unsigned>(*offset),
                                              toSource ? Mode::ToSource : Mode::ToHeader, target, cancelled);
  if (cancelled)
    return fail("cancelled");
  if (found.empty())
    return fail("Place the cursor in a function definition to move it.");
  const Definition *d = &found.front();
  if (!d->refuse.empty())
    return fail("Cannot move '" + d->name + "' to the " + to + ": " + d->refuse + ".");

  Plan p;
  p.file(file, text);
  p.file(target, targetText);
  if (toSource) {
    outlineInto(p, file, target, exists, {d});
  } else {
    // The header's declaration gets the body; the source loses it.
    const std::string &h = targetText;
    p.add(target, {d->declOnlyEnd, 0, " " + llvm::StringRef(d->body).ltrim().str()});
    unsigned semi = d->declOnlyEnd; // the ';' after the declaration goes
    while (semi < h.size() && (h[semi] == ' ' || h[semi] == '\t'))
      ++semi;
    if (semi < h.size() && h[semi] == ';')
      p.add(target, {semi, 1, ""});
    if (d->freeFunction)
      p.add(target, {d->declInlineAt, 0, "inline "});
    // Includes the body needs that the header does not reach.
    std::set<std::string> has;
    if (!tasks->empty())
      run(tasks->front(), target, overlays, [&] { return std::make_unique<Includes>(has); });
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
      p.add(target, {includeInsertion(h), 0, adds});
    auto [b, e] = wholeLines(text, d->declBegin, d->declEnd);
    p.add(file, {b, e - b, ""});
  }
  return finish(p, *tasks, overlays, params, {file, target}, d->name, "function", cancelled);
}

llvm::Expected<json::Value> planCreateMatching(Engine &engine, const json::Object &params,
                                               const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  std::string target = params.getString("target").value_or("").str();
  if (file.empty() || target.empty())
    return fail("files/createMatching needs file and target");
  std::vector<Overlay> overlays = parseOverlays(params);
  if (existing(overlays, target))
    return fail(llvm::sys::path::filename(target).str() + " exists already");
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto tasks = tasksFor(engine, params, fallback);
  if (!tasks)
    return tasks.takeError();
  std::string text = fileText(overlays, file);
  Plan p;
  p.file(file, text);
  p.file(target, "");

  if (isHeader(file)) {
    // A source for a header: its non-template inline functions move there.
    std::vector<Definition> found =
        definitions(*tasks, file, overlays, text, std::nullopt, Mode::ToSource, target, cancelled);
    if (cancelled)
      return fail("cancelled");
    std::vector<const Definition *> moving;
    for (const Definition &d : found)
      if (d.refuse.empty() && !d.skip)
        moving.push_back(&d);
    stays(p, found, "in the header", file);
    outlineInto(p, file, target, false, moving);
  } else {
    // A header for a source: a declaration of each function it defines with
    // external linkage that no header declares yet.
    std::vector<Definition> found =
        definitions(*tasks, file, overlays, text, std::nullopt, Mode::Declare, target, cancelled);
    if (cancelled)
      return fail("cancelled");
    std::set<std::string> includes;
    std::vector<std::string> open;
    std::string decls;
    auto closeTo = [&](size_t n) {
      while (open.size() > n) {
        llvm::StringRef ns(open.back());
        ns.consume_front("inline ");
        decls += "} // " + ns.str() + "\n";
        open.pop_back();
      }
    };
    for (const Definition &d : found) {
      if (d.skip || !d.refuse.empty())
        continue;
      size_t common = 0;
      while (common < open.size() && common < d.namespaces.size() && open[common] == d.namespaces[common])
        ++common;
      bool closed = open.size() > common;
      closeTo(common);
      if ((closed || open.size() < d.namespaces.size()) && !decls.empty() && !llvm::StringRef(decls).ends_with("{\n"))
        decls += "\n";
      while (open.size() < d.namespaces.size()) {
        decls += d.namespaces[open.size()] + " {\n";
        open.push_back(d.namespaces[open.size()]);
      }
      decls += (d.externC ? "extern \"C\" " : "") + d.declaration + ";\n";
      includes.insert(d.includes.begin(), d.includes.end());
      for (const Change &c : d.sourceChanges)
        p.add(file, c);
    }
    closeTo(0);
    stays(p, found, "out of the header", file);
    std::string header = "#pragma once\n";
    std::string system, quoted;
    for (const auto &line : includes)
      (line.find('<') != std::string::npos ? system : quoted) += line + "\n";
    if (!system.empty() || !quoted.empty())
      header += "\n" + system + quoted;
    if (!decls.empty())
      header += "\n" + decls;
    p.created.insert(fileKey(target));
    p.add(target, {0, 0, header});
    // The source includes its new header first.
    unsigned at = ownIncludeAt(text);
    p.add(file, {at, 0, includeLine(target, file) + (at < text.size() ? "\n\n" : "\n")});
  }
  return finish(p, *tasks, overlays, params, {file, target}, llvm::sys::path::filename(target).str(), "file",
                cancelled);
}

} // namespace opcode
