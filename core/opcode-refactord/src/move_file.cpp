// Move to file (R1, ADR-022): a free function or a class to another header.
#include "move.h"

#include "ast.h"
#include "move_internal.h"

#include <clang/AST/DeclTemplate.h>
#include <clang/Index/USRGeneration.h>
#include <llvm/Support/Path.h>

#include <algorithm>

namespace opcode {

namespace json = llvm::json;
using namespace ast;
using namespace mv;

namespace {

std::string usrFor(const clang::Decl *d) {
  llvm::SmallString<128> buf;
  if (!d || clang::index::generateUSRForDecl(d, buf))
    return "";
  return buf.str().str();
}

/// Text that moves: whole lines in its file, and its namespaces.
struct Piece {
  unsigned begin = 0, end = 0;         // the whole lines to remove
  std::string text;                    // what moves (comments above included)
  std::vector<std::string> namespaces; // lexical, outermost first
};

/// What moves, and what is left that still needs it.
struct Symbol {
  bool found = false;
  std::string refuse, name, usr;
  bool record = false;     // a class, struct, union or enum
  std::string forward;     // "class X;" when a pointer or reference is all the origin still needs
  std::vector<Piece> pieces;
  std::set<std::string> includes, needed; // for the file the pieces go to
  bool used = false, full = false;        // the rest of the file uses it: at all, not only indirectly
};

/// The lexical namespaces of `d`, outermost first; none in an extern "C"
/// block, a class, a function or an unnamed namespace.
std::optional<std::vector<std::string>> namespacesOf(const clang::Decl *d) {
  std::vector<std::string> out;
  for (const clang::DeclContext *dc = d->getLexicalDeclContext(); !dc->isTranslationUnit();
       dc = dc->getLexicalParent()) {
    const auto *ns = llvm::dyn_cast<clang::NamespaceDecl>(dc);
    if (!ns || ns->isAnonymousNamespace())
      return std::nullopt;
    out.insert(out.begin(), (ns->isInline() ? "inline namespace " : "namespace ") + ns->getNameAsString());
  }
  return out;
}

/// The whole lines of `d` (a declaration in the main file) as a piece.
std::optional<Piece> pieceOf(const clang::Decl *d, clang::ASTContext &ctx, const std::string &text, std::string &why) {
  auto r = rangeOf(d, ctx.getSourceManager(), ctx.getLangOpts());
  if (!r) {
    why = "it is written by a macro";
    return std::nullopt;
  }
  auto ns = namespacesOf(d);
  if (!ns) {
    why = "it is declared in an extern \"C\" block or an unnamed namespace";
    return std::nullopt;
  }
  auto [b, e] = wholeLines(text, r->first, r->second);
  unsigned end = r->second;
  while (end < text.size() && (text[end] == ' ' || text[end] == '\t'))
    ++end;
  if (end < text.size() && text[end] == ';')
    ++end;
  else
    end = r->second;
  // The text without the blank line wholeLines takes along at the end of a file.
  return Piece{b, e, llvm::StringRef(text).slice(b, end).ltrim("\r\n").str(), *ns};
}

/// Whether `d` is the symbol or declared inside it.
bool within(const clang::Decl *d, const std::string &usr) {
  if (!d)
    return false;
  if (usrFor(d) == usr)
    return true;
  for (const clang::DeclContext *c = d->getDeclContext(); c && !c->isFileContext(); c = c->getParent())
    if (const auto *r = llvm::dyn_cast<clang::TagDecl>(c))
      if (usrFor(r) == usr)
        return true;
  return false;
}

/// The uses of the symbol in the main file outside `skip` ranges: whether
/// any, and whether any needs more than a forward declaration.
struct Uses : clang::RecursiveASTVisitor<Uses> {
  Uses(clang::ASTContext &ctx, std::string usr, std::vector<std::pair<unsigned, unsigned>> skip)
      : ctx(ctx), sm(ctx.getSourceManager()), usr(std::move(usr)), skip(std::move(skip)) {}
  bool shouldVisitTemplateInstantiations() const { return false; }
  bool TraverseDecl(clang::Decl *d) {
    if (d && !llvm::isa<clang::TranslationUnitDecl>(d) && d->getBeginLoc().isValid() &&
        !sm.isInMainFile(sm.getExpansionLoc(d->getBeginLoc())))
      return true;
    return RecursiveASTVisitor::TraverseDecl(d);
  }
  bool TraversePointerTypeLoc(clang::PointerTypeLoc tl, bool qualifier = true) {
    indirect(tl.getPointeeLoc());
    return RecursiveASTVisitor::TraversePointerTypeLoc(tl, qualifier);
  }
  bool TraverseLValueReferenceTypeLoc(clang::LValueReferenceTypeLoc tl, bool qualifier = true) {
    indirect(tl.getPointeeLoc());
    return RecursiveASTVisitor::TraverseLValueReferenceTypeLoc(tl, qualifier);
  }
  bool TraverseRValueReferenceTypeLoc(clang::RValueReferenceTypeLoc tl, bool qualifier = true) {
    indirect(tl.getPointeeLoc());
    return RecursiveASTVisitor::TraverseRValueReferenceTypeLoc(tl, qualifier);
  }
  void indirect(clang::TypeLoc tl) {
    if (auto q = tl.getAs<clang::QualifiedTypeLoc>())
      tl = q.getUnqualifiedLoc();
    if (auto t = tl.getAs<clang::RecordTypeLoc>())
      pointees.insert(t.getNameLoc().getRawEncoding());
  }
  bool VisitTagTypeLoc(clang::TagTypeLoc tl) {
    if (usrFor(tl.getDecl()) == usr)
      use(tl.getNameLoc(), !pointees.count(tl.getNameLoc().getRawEncoding()));
    return true;
  }
  bool VisitTemplateSpecializationTypeLoc(clang::TemplateSpecializationTypeLoc tl) {
    if (const clang::TemplateDecl *t = tl.getTypePtr()->getTemplateName().getAsTemplateDecl())
      if (within(t->getTemplatedDecl(), usr))
        use(tl.getTemplateNameLoc(), true);
    return true;
  }
  bool VisitTypedefTypeLoc(clang::TypedefTypeLoc tl) {
    if (within(tl.getDecl(), usr))
      use(tl.getNameLoc(), true);
    return true;
  }
  bool VisitDeclRefExpr(clang::DeclRefExpr *e) {
    if (within(e->getDecl(), usr))
      use(e->getLocation(), true);
    return true;
  }
  bool VisitMemberExpr(clang::MemberExpr *e) {
    if (within(e->getMemberDecl(), usr))
      use(e->getMemberLoc(), true);
    return true;
  }
  bool VisitCXXConstructExpr(clang::CXXConstructExpr *e) {
    if (within(e->getConstructor(), usr))
      use(e->getBeginLoc(), true);
    return true;
  }
  void use(clang::SourceLocation loc, bool needsFull) {
    clang::SourceLocation at = sm.getFileLoc(loc);
    if (!sm.isInMainFile(at))
      return;
    unsigned o = sm.getFileOffset(at);
    for (const auto &[b, e] : skip)
      if (b <= o && o < e)
        return;
    used = true;
    full = full || needsFull;
  }

  clang::ASTContext &ctx;
  const clang::SourceManager &sm;
  std::string usr;
  std::vector<std::pair<unsigned, unsigned>> skip;
  std::set<clang::SourceLocation::UIntTy> pointees;
  bool used = false, full = false;
};

/// The symbol at the cursor in the origin header: its declaration, members
/// defined outside its class, what they need, and the header's other uses.
class SymbolFinder : public clang::ASTConsumer {
public:
  SymbolFinder(Symbol &s, unsigned cursor, const std::string &text, std::string target)
      : s_(s), cursor_(cursor), text_(text), target_(std::move(target)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    struct Find : MainFileVisitor<Find> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitNamedDecl(clang::NamedDecl *d) {
        if (!d->getDeclContext()->isFileContext() || !d->getIdentifier())
          return true;
        bool candidate = false;
        if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d))
          candidate = !f->isImplicit();
        else if (const auto *t = llvm::dyn_cast<clang::TagDecl>(d))
          candidate = t->isThisDeclarationADefinition();
        if (!candidate)
          return true;
        auto r = rangeOf(d, sm_, ctx_.getLangOpts());
        if (r && r->first <= cursor && cursor <= r->second)
          best = d;
        return true;
      }
      unsigned cursor = 0;
      const clang::NamedDecl *best = nullptr;
    } find(ctx);
    find.cursor = cursor_;
    find.TraverseAST(ctx);
    const clang::NamedDecl *d = find.best;
    if (!d)
      return;
    s_.found = true;
    s_.name = d->getNameAsString();
    s_.usr = usrFor(d);
    std::string &why = s_.refuse;
    const clang::Decl *outer = d;
    if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d)) {
      if (f->isMain()) {
        why = "main stays where it is";
        return;
      }
      if (f->getDescribedFunctionTemplate())
        outer = f->getDescribedFunctionTemplate();
      for (const clang::FunctionDecl *r : f->redecls())
        if (r != f && sm.isInMainFile(sm.getFileLoc(r->getLocation()))) {
          why = "it is declared more than once in this header";
          return;
        }
    } else {
      const auto *t = llvm::cast<clang::TagDecl>(d);
      s_.record = true;
      if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(t)) {
        if (r->getDescribedClassTemplate())
          outer = r->getDescribedClassTemplate();
        else
          s_.forward = r->getKindName().str() + " " + s_.name + ";";
      }
    }
    auto main = pieceOf(outer, ctx, text_, why);
    if (!main)
      return;
    s_.pieces.push_back(*main);

    // Members of a class defined outside it in this header.
    if (s_.record) {
      struct Outside : MainFileVisitor<Outside> {
        using MainFileVisitor::MainFileVisitor;
        bool VisitDecl(clang::Decl *d) {
          if (!llvm::isa<clang::FunctionDecl, clang::VarDecl, clang::TagDecl>(d) || d->isImplicit())
            return true;
          if (d->getLexicalDeclContext() == d->getDeclContext() || !d->getDeclContext()->isRecord())
            return true;
          if (within(d, usr)) {
            const clang::Decl *o = d;
            if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d); f && f->getDescribedFunctionTemplate())
              o = f->getDescribedFunctionTemplate();
            found.push_back(o);
          }
          return true;
        }
        std::string usr;
        std::vector<const clang::Decl *> found;
      } outside(ctx);
      outside.usr = s_.usr;
      outside.TraverseAST(ctx);
      for (const clang::Decl *o : outside.found) {
        auto p = pieceOf(o, ctx, text_, why);
        if (!p)
          return;
        s_.pieces.push_back(*p);
      }
    }

    // What the pieces need: includes, nothing that stays here.
    Names names;
    names.TraverseDecl(const_cast<clang::Decl *>(outer));
    std::vector<std::pair<unsigned, unsigned>> ranges;
    for (const Piece &p : s_.pieces)
      ranges.push_back({p.begin, p.end});
    auto inPieces = [&](const clang::Decl *x) {
      clang::SourceLocation at = sm.getFileLoc(x->getLocation());
      if (!sm.isInMainFile(at))
        return false;
      unsigned o = sm.getFileOffset(at);
      return std::any_of(ranges.begin(), ranges.end(), [&](auto r) { return r.first <= o && o < r.second; });
    };
    std::vector<std::string> local;
    reachingIncludes(sm, names.decls, text_, target_, s_.includes, s_.needed, &local,
                     [&](const clang::Decl *x) { return inPieces(x) || within(x, s_.usr) || llvm::isa<clang::ParmVarDecl>(x); });
    if (!local.empty()) {
      why = "it uses " + local.front() + ", which stays in this header (move that first)";
      return;
    }
    // The header's other uses of it.
    Uses uses(ctx, s_.usr, ranges);
    uses.TraverseAST(ctx);
    s_.used = uses.used;
    s_.full = uses.full;
  }

private:
  Symbol &s_;
  unsigned cursor_;
  const std::string &text_;
  std::string target_;
};

/// The symbol's definitions in a source (its own or its members'), and what
/// they need.
class DefinitionsOf : public clang::ASTConsumer {
public:
  DefinitionsOf(Symbol &s, std::string usr, const std::string &text, std::string target)
      : s_(s), usr_(std::move(usr)), text_(text), target_(std::move(target)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    struct Defs : MainFileVisitor<Defs> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        if (!f->doesThisDeclarationHaveABody() || f->isImplicit())
          return true;
        // The function itself, or a member defined outside its class.
        bool member = !f->getDeclContext()->isFileContext() && f->getLexicalDeclContext()->isFileContext();
        if (usrFor(f) == usr || (member && within(f, usr)))
          found.push_back(f);
        return true;
      }
      bool VisitVarDecl(clang::VarDecl *v) {
        if (v->isStaticDataMember() && v->isThisDeclarationADefinition() && v->getLexicalDeclContext()->isFileContext() &&
            within(v, usr))
          found.push_back(v);
        return true;
      }
      std::string usr;
      std::vector<const clang::Decl *> found;
    } defs(ctx);
    defs.usr = usr_;
    defs.TraverseAST(ctx);
    Names names;
    for (const clang::Decl *d : defs.found) {
      auto p = pieceOf(d, ctx, text_, s_.refuse);
      if (!p)
        return;
      s_.pieces.push_back(*p);
      names.TraverseDecl(const_cast<clang::Decl *>(d));
    }
    std::vector<std::pair<unsigned, unsigned>> ranges;
    for (const Piece &p : s_.pieces)
      ranges.push_back({p.begin, p.end});
    auto inPieces = [&](const clang::Decl *x) {
      clang::SourceLocation at = sm.getFileLoc(x->getLocation());
      if (!sm.isInMainFile(at))
        return false;
      unsigned o = sm.getFileOffset(at);
      return std::any_of(ranges.begin(), ranges.end(), [&](auto r) { return r.first <= o && o < r.second; });
    };
    std::vector<std::string> local;
    reachingIncludes(sm, names.decls, text_, target_, s_.includes, s_.needed, &local,
                     [&](const clang::Decl *x) { return inPieces(x) || within(x, usr_) || llvm::isa<clang::ParmVarDecl>(x); });
    if (!local.empty())
      s_.refuse = "its definition uses " + local.front() + ", which stays in the source (move that first)";
    Uses uses(ctx, usr_, ranges);
    uses.TraverseAST(ctx);
    s_.used = uses.used;
    s_.full = uses.full;
  }

private:
  Symbol &s_;
  std::string usr_;
  const std::string &text_;
  std::string target_;
};

/// Whether a file uses the symbol (outside `skip`).
class UsesOf : public clang::ASTConsumer {
public:
  UsesOf(bool &used, std::string usr) : used_(used), usr_(std::move(usr)) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    Uses uses(ctx, usr_, {});
    uses.TraverseAST(ctx);
    used_ = uses.used;
  }

private:
  bool &used_;
  std::string usr_;
};

/// The pieces in their namespaces, a blank line between them.
std::string grouped(const std::vector<Piece> &pieces) {
  std::string out;
  std::vector<std::string> open;
  auto closeTo = [&](size_t n) {
    while (open.size() > n) {
      llvm::StringRef ns(open.back());
      ns.consume_front("inline ");
      out += "} // " + ns.str() + "\n";
      open.pop_back();
    }
  };
  for (const Piece &p : pieces) {
    size_t common = 0;
    while (common < open.size() && common < p.namespaces.size() && open[common] == p.namespaces[common])
      ++common;
    closeTo(common);
    if (!out.empty())
      out += "\n";
    while (open.size() < p.namespaces.size()) {
      out += p.namespaces[open.size()] + " {\n";
      open.push_back(p.namespaces[open.size()]);
    }
    out += llvm::StringRef(p.text).rtrim().str() + "\n";
  }
  closeTo(0);
  return out;
}

/// Include lines, system ones first.
std::string includeBlock(const std::set<std::string> &lines, const std::string &into) {
  std::string system, quoted;
  for (const auto &line : lines)
    if (into.find(line) == std::string::npos)
      (line.find('<') != std::string::npos ? system : quoted) += line + "\n";
  return system + quoted;
}

/// Whether `text` includes `header` (by its file name).
bool includes(const std::string &text, const std::string &header) {
  std::string name = llvm::sys::path::filename(header).str();
  for (size_t at = text.find(name + "\""); at != std::string::npos; at = text.find(name + "\"", at + 1))
    if (at > 0 && (text[at - 1] == '"' || text[at - 1] == '/'))
      return true;
  return false;
}

} // namespace

llvm::Expected<json::Value> planMoveToFile(Engine &engine, const json::Object &params,
                                           const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  std::string target = params.getString("target").value_or("").str();
  std::string originSource = params.getString("originSource").value_or("").str();
  std::string targetSource = params.getString("targetSource").value_or("").str();
  auto offset = params.getInteger("offset");
  if (file.empty() || target.empty() || !offset)
    return fail("move/file needs file, offset and target");
  if (!isHeader(file))
    return fail("Move to File moves a declaration from a header; open the header that declares it.");
  if (!isHeader(target))
    return fail("Move to File moves to a header (" + llvm::sys::path::filename(target).str() + " is not one).");
  if (fileKey(file) == fileKey(target))
    return fail("The symbol is in " + llvm::sys::path::filename(target).str() + " already.");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto tasks = tasksFor(engine, params, fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return fail("no configuration to parse in");
  const Task &first = tasks->front();
  std::string text = fileText(overlays, file);
  bool targetExists = existing(overlays, target);
  std::string targetText = targetExists ? fileText(overlays, target) : std::string();
  if (!originSource.empty() && !existing(overlays, originSource))
    originSource.clear();
  if (fileKey(originSource) == fileKey(targetSource))
    targetSource.clear(); // one source for both: the definitions stay
  bool targetSourceExists = !targetSource.empty() && existing(overlays, targetSource);

  // The symbol in the origin header.
  Symbol s;
  run(first, file, overlays, [&] { return std::make_unique<SymbolFinder>(s, static_cast<unsigned>(*offset), text, target); });
  if (cancelled)
    return fail("cancelled");
  if (!s.found)
    return fail("Place the cursor on a function or class declared at namespace scope to move it.");
  if (!s.refuse.empty())
    return fail("Cannot move '" + s.name + "': " + s.refuse + ".");

  // Its definitions in the origin source.
  Symbol defs;
  std::string originText;
  if (!originSource.empty() && !targetSource.empty()) {
    originText = fileText(overlays, originSource);
    run(first, originSource, overlays,
        [&] { return std::make_unique<DefinitionsOf>(defs, s.usr, originText, targetSource); });
    if (!defs.refuse.empty())
      return fail("Cannot move '" + s.name + "': " + defs.refuse + ".");
  }

  Plan p;
  p.file(file, text);
  p.file(target, targetText);
  // The origin header: without the pieces; it includes the target or
  // declares the class forward when it still names it.
  for (size_t i = 0; i < s.pieces.size(); ++i) {
    const Piece &x = s.pieces[i];
    std::string keep;
    if (i == 0 && s.used && !s.full && !s.forward.empty())
      keep = s.forward + "\n" + (x.end >= 2 && text[x.end - 1] == '\n' && text[x.end - 2] == '\n' ? "\n" : "");
    p.add(file, {x.begin, x.end - x.begin, keep});
  }
  if (s.used && (s.full || s.forward.empty()))
    p.add(file, {includeInsertion(text), 0, includeLine(target, file) + "\n"});
  // The target header: the pieces at its end, with their includes.
  if (!targetExists) {
    p.created.insert(fileKey(target));
    std::string inc = includeBlock(s.includes, "");
    p.add(target, {0, 0, "#pragma once\n\n" + (inc.empty() ? "" : inc + "\n") + grouped(s.pieces)});
  } else {
    std::string inc = includeBlock(s.includes, targetText);
    if (!inc.empty())
      p.add(target, {includeInsertion(targetText), 0, inc});
    std::string sep = targetText.empty() ? "" : targetText.back() == '\n' ? "\n" : "\n\n";
    p.add(target, {static_cast<unsigned>(targetText.size()), 0, sep + grouped(s.pieces)});
  }
  // The definitions: from the origin source to the target's.
  std::vector<std::string> checkFiles{file, target};
  if (!defs.pieces.empty()) {
    p.file(originSource, originText);
    for (const Piece &x : defs.pieces)
      p.add(originSource, {x.begin, x.end - x.begin, ""});
    std::string own = includeLine(target, targetSource);
    if (!targetSourceExists) {
      p.file(targetSource, "");
      p.created.insert(fileKey(targetSource));
      std::string inc = includeBlock(defs.includes, own);
      p.add(targetSource, {0, 0, own + "\n" + (inc.empty() ? "" : "\n" + inc) + "\n" + grouped(defs.pieces)});
    } else {
      std::string ts = fileText(overlays, targetSource);
      p.file(targetSource, ts);
      std::string inc = (includes(ts, target) ? "" : own + "\n") + includeBlock(defs.includes, ts);
      if (!inc.empty())
        p.add(targetSource, {includeInsertion(ts), 0, inc});
      std::string sep = ts.empty() ? "" : ts.back() == '\n' ? "\n" : "\n\n";
      p.add(targetSource, {static_cast<unsigned>(ts.size()), 0, sep + grouped(defs.pieces)});
    }
    checkFiles.push_back(originSource);
    checkFiles.push_back(targetSource);
  }
  // Every other file that uses it includes the target.
  std::vector<std::string> users;
  if (!originSource.empty() && defs.used)
    users.push_back(originSource);
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString()) {
        std::string k = fileKey(*f);
        if (k == fileKey(file) || k == fileKey(target) || k == fileKey(originSource) || k == fileKey(targetSource))
          continue;
        bool used = false;
        run(first, f->str(), overlays, [&] { return std::make_unique<UsesOf>(used, s.usr); });
        if (used)
          users.push_back(f->str());
        if (cancelled)
          return fail("cancelled");
      }
  for (const std::string &u : users) {
    std::string ut = fileText(overlays, u);
    if (includes(ut, target))
      continue;
    if (!p.texts.count(fileKey(u)))
      p.file(u, ut);
    p.add(u, {includeInsertion(ut), 0, includeLine(target, u) + "\n"});
    checkFiles.push_back(u);
  }
  return finish(p, *tasks, overlays, params, checkFiles, s.name, s.record ? "class" : "function", cancelled);
}

} // namespace opcode
