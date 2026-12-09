// Move to namespace (R1, ADR-022): a free function or a class into another
// namespace; its declarations are wrapped, its uses qualified.
#include "move.h"

#include "ast.h"
#include "move_internal.h"

#include <clang/AST/DeclTemplate.h>
#include <clang/AST/ExprCXX.h>
#include <clang/Index/USRGeneration.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <functional>

namespace opcode {

namespace json = llvm::json;
using namespace ast;
using namespace mv;

namespace {

std::string usrOf(const clang::Decl *d) {
  llvm::SmallString<128> buf;
  if (!d || clang::index::generateUSRForDecl(d, buf))
    return "";
  return buf.str().str();
}

std::vector<std::string> split(llvm::StringRef qualified) {
  std::vector<std::string> out;
  qualified.consume_front("::");
  while (!qualified.empty()) {
    auto [head, rest] = qualified.split("::");
    out.push_back(head.trim().str());
    qualified = rest;
  }
  return out;
}

std::string join(const std::vector<std::string> &parts, size_t from = 0) {
  std::string out;
  for (size_t i = from; i < parts.size(); ++i)
    out += (out.empty() ? "" : "::") + parts[i];
  return out;
}

/// The namespaces of a declaration context, outermost first (inline ones
/// included); none for an unnamed namespace or a class or function scope.
std::optional<std::vector<std::string>> chainOf(const clang::DeclContext *dc, bool lexical) {
  std::vector<std::string> out;
  for (; dc && !dc->isTranslationUnit(); dc = lexical ? dc->getLexicalParent() : dc->getParent()) {
    if (llvm::isa<clang::LinkageSpecDecl>(dc))
      continue;
    const auto *ns = llvm::dyn_cast<clang::NamespaceDecl>(dc);
    if (!ns || ns->isAnonymousNamespace())
      return std::nullopt;
    out.insert(out.begin(), ns->getNameAsString());
  }
  return out;
}

/// `text` without the empty namespace blocks (`namespace x {` and its `}`
/// with only blank lines between) that `original` does not have, and one
/// blank line around each.
std::string dropEmptyBlocks(std::string text, const std::string &original) {
  for (bool again = true; again;) {
    again = false;
    std::vector<std::pair<size_t, size_t>> lines; // [begin, end incl. '\n')
    for (size_t pos = 0; pos < text.size();) {
      size_t nl = text.find('\n', pos);
      size_t end = nl == std::string::npos ? text.size() : nl + 1;
      lines.push_back({pos, end});
      pos = end;
    }
    auto line = [&](size_t i) { return llvm::StringRef(text).slice(lines[i].first, lines[i].second).trim(); };
    for (size_t i = 0; i < lines.size() && !again; ++i) {
      llvm::StringRef l = line(i);
      l.consume_front("inline ");
      if (!l.consume_front("namespace ") || !l.consume_back("{"))
        continue;
      std::string name = l.trim().str();
      size_t j = i + 1;
      while (j < lines.size() && line(j).empty())
        ++j;
      if (j == lines.size() || !(line(j) == "}" || line(j) == "} // namespace " + name))
        continue;
      std::string block = text.substr(lines[i].first, lines[j].second - lines[i].first);
      if (original.find(block) != std::string::npos)
        continue;
      size_t from = lines[i].first, to = lines[j].second;
      bool blankBefore = i == 0 || line(i - 1).empty();
      bool blankAfter = j + 1 == lines.size() || line(j + 1).empty();
      if (blankBefore && j + 1 < lines.size() && blankAfter)
        to = lines[j + 1].second;
      else if (blankBefore && i > 0 && j + 1 == lines.size())
        from = lines[i - 1].first;
      text.erase(from, to - from);
      again = true;
    }
  }
  return text;
}

/// The symbol at the cursor.
struct Symbol {
  bool found = false;
  std::string refuse, name, usr;
  bool record = false;
  std::vector<std::string> from; // its namespace
};

class SymbolAt : public clang::ASTConsumer {
public:
  SymbolAt(Symbol &s, unsigned cursor) : s_(s), cursor_(cursor) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct Find : MainFileVisitor<Find> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitNamedDecl(clang::NamedDecl *d) {
        if (!d->getDeclContext()->isFileContext() || !d->getIdentifier() ||
            !llvm::isa<clang::FunctionDecl, clang::TagDecl>(d) || d->isImplicit())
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
    s_.usr = usrOf(d);
    s_.record = llvm::isa<clang::TagDecl>(d);
    if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d)) {
      if (f->isMain())
        s_.refuse = "main belongs to the global namespace";
      else if (f->isExternC())
        s_.refuse = "it has C linkage";
    }
    auto from = chainOf(d->getDeclContext(), false);
    if (!from)
      s_.refuse = "it is in an unnamed namespace";
    else
      s_.from = *from;
  }

private:
  Symbol &s_;
  unsigned cursor_;
};

/// The edits in one file: its declarations of the symbol wrapped in the
/// target namespace, its uses qualified.
class Rewrite : public clang::ASTConsumer {
public:
  Rewrite(const Symbol &s, std::vector<std::string> to, const std::string &text, std::vector<Change> &out,
          std::string &refuse)
      : s_(s), to_(std::move(to)), text_(text), out_(out), refuse_(refuse) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    std::string target = join(to_) + "::";
    // 1. Its declarations in this file.
    struct Decls : MainFileVisitor<Decls> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitDecl(clang::Decl *d) {
        if ((llvm::isa<clang::FunctionDecl>(d) || llvm::isa<clang::TagDecl>(d)) && !d->isImplicit() &&
            d->getDeclContext()->isFileContext() && usrOf(d) == usr)
          found.push_back(d);
        return true;
      }
      std::string usr;
      std::vector<const clang::Decl *> found;
    } decls(ctx);
    decls.usr = s_.usr;
    decls.TraverseAST(ctx);
    std::vector<std::pair<unsigned, unsigned>> inside; // text that ends up in the target namespace
    for (const clang::Decl *d : decls.found) {
      const clang::Decl *outer = d;
      if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d); f && f->getDescribedFunctionTemplate())
        outer = f->getDescribedFunctionTemplate();
      if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(d); r && r->getDescribedClassTemplate())
        outer = r->getDescribedClassTemplate();
      if (d->getFriendObjectKind() != clang::Decl::FOK_None)
        continue;
      auto range = rangeOf(outer, sm, ctx.getLangOpts());
      if (!range) {
        refuse_ = "a declaration of it is written by a macro";
        return;
      }
      inside.push_back(*range);
      // A definition with a qualified name: the qualifier changes.
      const clang::NestedNameSpecifierLoc q = llvm::isa<clang::DeclaratorDecl>(d)
                                                  ? llvm::cast<clang::DeclaratorDecl>(d)->getQualifierLoc()
                                                  : llvm::cast<clang::TagDecl>(d)->getQualifierLoc();
      if (q) {
        auto b = placeOf(sm, q.getBeginLoc());
        auto n = placeOf(sm, llvm::cast<clang::NamedDecl>(d)->getLocation());
        if (!b || !n) {
          refuse_ = "a declaration of it is written by a macro";
          return;
        }
        bool global = llvm::StringRef(text_).substr(b->second).starts_with("::");
        out_.push_back({b->second, n->second - b->second, (global ? "::" : "") + target});
        continue;
      }
      auto lexical = chainOf(d->getLexicalDeclContext(), true);
      if (!lexical || *lexical != s_.from) {
        refuse_ = "a declaration of it is not written in its namespace";
        return;
      }
      // Wrap its whole lines: leave the namespaces down to the common
      // part, enter the target's, and back.
      unsigned b = lineStartOf(text_, range->first);
      if (!llvm::StringRef(text_).slice(b, range->first).trim().empty()) {
        refuse_ = "a declaration of it shares its line with other code";
        return;
      }
      while (b > 0) { // comment lines above go along
        unsigned prev = lineStartOf(text_, b - 1);
        if (!llvm::StringRef(text_).slice(prev, b).trim().starts_with("//"))
          break;
        b = prev;
      }
      unsigned e = range->second;
      while (e < text_.size() && (text_[e] == ' ' || text_[e] == '\t'))
        ++e;
      if (e < text_.size() && text_[e] == ';')
        ++e;
      while (e < text_.size() && (text_[e] == ' ' || text_[e] == '\t' || text_[e] == '\r'))
        ++e;
      if (e < text_.size() && text_[e] == '\n')
        ++e;
      size_t k = 0;
      while (k < s_.from.size() && k < to_.size() && s_.from[k] == to_[k])
        ++k;
      std::string before, after;
      for (size_t i = s_.from.size(); i-- > k;)
        before += "} // namespace " + s_.from[i] + "\n";
      if (!before.empty())
        before += "\n";
      for (size_t j = k; j < to_.size(); ++j)
        before += "namespace " + to_[j] + " {\n";
      for (size_t j = to_.size(); j-- > k;)
        after += "} // namespace " + to_[j] + "\n";
      if (k < s_.from.size())
        after += "\n";
      for (size_t i = k; i < s_.from.size(); ++i)
        after += "namespace " + s_.from[i] + " {\n";
      if (e == text_.size() && (text_.empty() || text_.back() != '\n'))
        after = "\n" + after;
      out_.push_back({b, 0, before});
      out_.push_back({e, 0, after});
    }

    // 2. Its uses: qualified with the target unless inside it; and, inside
    // what moves, names of the old namespace that the new one does not see.
    struct Namespaces : MainFileVisitor<Namespaces> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitNamespaceDecl(clang::NamespaceDecl *n) {
        auto r = rangeOf(n, sm_, ctx_.getLangOpts());
        auto chain = chainOf(n, true);
        if (r && chain)
          blocks.push_back({r->first, r->second, join(*chain)});
        return true;
      }
      std::vector<std::tuple<unsigned, unsigned, std::string>> blocks;
    } namespaces(ctx);
    namespaces.TraverseAST(ctx);
    std::string toName = join(to_);
    auto inTarget = [&](unsigned o) {
      for (const auto &[b, e] : inside)
        if (b <= o && o <= e)
          return true;
      for (const auto &[b, e, name] : namespaces.blocks)
        if (b <= o && o <= e && (name == toName || llvm::StringRef(name).starts_with(toName + "::")))
          return true;
      return false;
    };
    auto inMoved = [&](unsigned o) {
      return std::any_of(inside.begin(), inside.end(), [&](auto r) { return r.first <= o && o <= r.second; });
    };
    // A namespace the old one sees and the target does not.
    auto lost = [&](const clang::Decl *d) -> std::optional<std::string> {
      auto home = chainOf(d->getDeclContext()->getRedeclContext(), false);
      if (!home || home->empty() || home->size() > s_.from.size())
        return std::nullopt;
      if (!std::equal(home->begin(), home->end(), s_.from.begin()))
        return std::nullopt; // not enclosing the old namespace
      if (home->size() <= to_.size() && std::equal(home->begin(), home->end(), to_.begin()))
        return std::nullopt; // the target sees it too
      return join(*home) + "::";
    };

    struct Uses : clang::RecursiveASTVisitor<Uses> {
      bool shouldVisitTemplateInstantiations() const { return false; }
      bool TraverseDecl(clang::Decl *d) {
        if (d && !llvm::isa<clang::TranslationUnitDecl>(d) && d->getBeginLoc().isValid() &&
            !sm->isInMainFile(sm->getExpansionLoc(d->getBeginLoc())))
          return true;
        return RecursiveASTVisitor::TraverseDecl(d);
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *e) {
        ref(e->getDecl(), e->getQualifierLoc(), e->getLocation());
        return true;
      }
      bool VisitTagTypeLoc(clang::TagTypeLoc tl) {
        ref(tl.getDecl(), tl.getQualifierLoc(), tl.getNameLoc());
        return true;
      }
      bool VisitTemplateSpecializationTypeLoc(clang::TemplateSpecializationTypeLoc tl) {
        if (const clang::TemplateDecl *t = tl.getTypePtr()->getTemplateName().getAsTemplateDecl())
          ref(t->getTemplatedDecl(), tl.getQualifierLoc(), tl.getTemplateNameLoc());
        return true;
      }
      bool VisitTypedefTypeLoc(clang::TypedefTypeLoc tl) {
        ref(tl.getDecl(), tl.getQualifierLoc(), tl.getNameLoc());
        return true;
      }
      bool VisitUsingDecl(clang::UsingDecl *u) {
        for (const clang::UsingShadowDecl *sh : u->shadows())
          if (usrOf(sh->getTargetDecl()) == self->s_.usr) {
            ref(sh->getTargetDecl(), u->getQualifierLoc(), u->getLocation());
            break;
          }
        return true;
      }
      bool VisitOverloadExpr(clang::OverloadExpr *e) {
        for (const clang::NamedDecl *d : e->decls())
          if (usrOf(d->getUnderlyingDecl()) == self->s_.usr && !e->getQualifierLoc()) {
            failure = "a template calls it through a dependent name (qualify that call first)";
            return true;
          }
        for (const clang::NamedDecl *d : e->decls())
          if (usrOf(d->getUnderlyingDecl()) == self->s_.usr) {
            ref(d->getUnderlyingDecl(), e->getQualifierLoc(), e->getNameLoc());
            break;
          }
        return true;
      }
      void ref(const clang::NamedDecl *d, clang::NestedNameSpecifierLoc q, clang::SourceLocation name) {
        if (!d || !failure.empty())
          return;
        bool symbol = usrOf(d) == self->s_.usr ||
                      (llvm::isa<clang::FunctionDecl>(d) &&
                       usrOf(llvm::cast<clang::FunctionDecl>(d)->getCanonicalDecl()) == self->s_.usr);
        if (!symbol && !(llvm::isa<clang::FunctionDecl, clang::TagDecl, clang::VarDecl, clang::TypedefNameDecl,
                                   clang::EnumConstantDecl>(d)))
          return;
        if (name.isMacroID()) {
          if (symbol && sm->isInMainFile(sm->getExpansionLoc(name)))
            failure = "a use of it is in a macro";
          return;
        }
        if (!sm->isInMainFile(name))
          return;
        unsigned at = sm->getFileOffset(name);
        std::string qualifier;
        if (symbol) {
          if (inTarget(at))
            return;
          qualifier = relative(at);
        } else {
          if (q || !inMoved(at))
            return;
          auto l = lost(d);
          if (!l)
            return;
          qualifier = *l;
        }
        unsigned from = at;
        if (q) {
          auto b = placeOf(*sm, q.getBeginLoc());
          if (!b) {
            failure = "a use of it is written by a macro";
            return;
          }
          from = b->second;
          if (llvm::StringRef(*text).substr(from).starts_with("::"))
            qualifier = "::" + qualifier;
        }
        if (edited.insert(from).second)
          out->push_back({from, at - from, qualifier});
      }
      Rewrite *self = nullptr;
      const clang::SourceManager *sm = nullptr;
      const std::string *text = nullptr;
      std::vector<Change> *out = nullptr;
      std::function<bool(unsigned)> inTarget, inMoved;
      std::function<std::optional<std::string>(const clang::Decl *)> lost;
      std::function<std::string(unsigned)> relative;
      std::string failure;
      std::set<unsigned> edited;
    } uses;
    uses.self = this;
    uses.sm = &sm;
    uses.text = &text_;
    uses.out = &out_;
    uses.inTarget = inTarget;
    uses.inMoved = inMoved;
    uses.lost = lost;
    // The target as seen from the namespace a use is in: without the part
    // they share.
    uses.relative = [&](unsigned o) {
      const std::string *innermost = nullptr;
      unsigned best = 0;
      for (const auto &[b, e, name] : namespaces.blocks)
        if (b <= o && o <= e && (!innermost || b >= best)) {
          innermost = &name;
          best = b;
        }
      std::vector<std::string> here = innermost ? split(*innermost) : std::vector<std::string>{};
      size_t k = 0;
      while (k < here.size() && k + 1 < to_.size() && here[k] == to_[k])
        ++k;
      return join(to_, k) + "::";
    };
    uses.TraverseAST(ctx);
    if (!uses.failure.empty()) {
      refuse_ = uses.failure;
      return;
    }
    // Namespace blocks the edit left empty go, as one change.
    std::string result = applyChanges(text_, out_);
    std::string cleaned = dropEmptyBlocks(result, text_);
    if (cleaned != result) {
      size_t pre = 0;
      while (pre < text_.size() && pre < cleaned.size() && text_[pre] == cleaned[pre])
        ++pre;
      size_t suf = 0;
      while (suf < text_.size() - pre && suf < cleaned.size() - pre &&
             text_[text_.size() - 1 - suf] == cleaned[cleaned.size() - 1 - suf])
        ++suf;
      out_.assign(1, Change{static_cast<unsigned>(pre), static_cast<unsigned>(text_.size() - suf - pre),
                            cleaned.substr(pre, cleaned.size() - suf - pre)});
    }
  }

  const Symbol &s_;
  std::vector<std::string> to_;
  const std::string &text_;
  std::vector<Change> &out_;
  std::string &refuse_;
};

} // namespace

llvm::Expected<json::Value> planMoveToNamespace(Engine &engine, const json::Object &params,
                                                const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  std::string ns = params.getString("namespace").value_or("").str();
  auto offset = params.getInteger("offset");
  if (file.empty() || !offset)
    return fail("move/namespace needs file, offset and namespace");
  std::vector<std::string> to = split(ns);
  for (const std::string &part : to)
    if (part.empty() || !isIdent(part))
      return fail("'" + ns + "' is not a namespace name.");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto tasks = tasksFor(engine, params, fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return fail("no configuration to parse in");
  const Task &first = tasks->front();

  Symbol s;
  run(first, file, overlays, [&] { return std::make_unique<SymbolAt>(s, static_cast<unsigned>(*offset)); });
  if (cancelled)
    return fail("cancelled");
  if (!s.found)
    return fail("Place the cursor on the declaration of a function or class at namespace scope to move it.");
  if (!s.refuse.empty())
    return fail("Cannot move '" + s.name + "' to a namespace: " + s.refuse + ".");
  if (s.from == to)
    return fail("'" + s.name + "' is in " + (to.empty() ? "the global namespace" : join(to)) + " already.");
  if (to.empty())
    return fail("Name the namespace to move '" + s.name + "' to.");

  // Every candidate: its declarations wrapped, its uses qualified.
  std::vector<std::string> files{file};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString())
        if (std::none_of(files.begin(), files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*f); }))
          files.push_back(f->str());
  Plan p;
  std::vector<std::string> changed;
  for (const std::string &f : files) {
    if (cancelled)
      return fail("cancelled");
    std::string text = fileText(overlays, f);
    std::vector<Change> cs;
    std::string refuse;
    run(first, f, overlays, [&] { return std::make_unique<Rewrite>(s, to, text, cs, refuse); });
    if (!refuse.empty())
      return fail("Cannot move '" + s.name + "' to " + join(to) + " (" + llvm::sys::path::filename(f).str() +
                  "): " + refuse + ".");
    if (cs.empty())
      continue;
    p.file(f, text);
    for (Change &c : cs)
      p.add(f, std::move(c));
    changed.push_back(f);
  }
  if (changed.empty())
    return fail("Nothing declares '" + s.name + "' in the files searched.");
  return finish(p, *tasks, overlays, params, changed, s.name, s.record ? "class" : "function", cancelled);
}

} // namespace opcode
