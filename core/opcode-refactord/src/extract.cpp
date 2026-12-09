#include "extract.h"

#include <clang/AST/ASTConsumer.h>
#include <clang/AST/ASTContext.h>
#include <clang/AST/ExprCXX.h>
#include <clang/AST/ParentMapContext.h>
#include <clang/AST/RecursiveASTVisitor.h>
#include <clang/AST/StmtCXX.h>
#include <clang/Basic/IdentifierTable.h>
#include <clang/Basic/SourceManager.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Frontend/FrontendAction.h>
#include <clang/Lex/Lexer.h>
#include <llvm/ADT/FoldingSet.h>
#include <llvm/Support/MemoryBuffer.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <optional>
#include <set>
#include <thread>

namespace opcode {

namespace json = llvm::json;

namespace {

using Error = std::tuple<std::string, unsigned, std::string>; // file key, line, message

/// Another occurrence of the expression.
struct Other {
  unsigned begin, end;
  bool safe; // provably the same value as at the declaration
};

/// What one configuration says about the selection.
struct Analysis {
  bool parsed = false;
  bool found = false;
  std::string refuse; // why it cannot be extracted
  std::map<std::string, std::string> warnings; // code → message
  unsigned insertAt = 0;
  bool ownLine = true;     // insert a line before the statement's line
  std::string indent;      // of the statement's line
  std::string declaration; // without the initializer: "auto name", "int *name"
  std::vector<Other> others;
  std::vector<Error> errors;
};

/// What one configuration says about the extracted text.
struct Check {
  bool parsed = false;
  std::vector<std::string> clashes;
  std::vector<Error> errors;
};

std::string fileText(const std::vector<Overlay> &overlays, const std::string &path) {
  std::string key = fileKey(path);
  for (const auto &o : overlays)
    if (fileKey(o.path) == key)
      return o.text;
  auto buf = llvm::MemoryBuffer::getFile(path, /*IsText=*/false, /*RequiresNullTerminator=*/false);
  return buf ? (*buf)->getBuffer().str() : std::string();
}

bool isIdent(const std::string &s) {
  if (s.empty() || std::isdigit(static_cast<unsigned char>(s[0])))
    return false;
  return std::all_of(s.begin(), s.end(), [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; });
}

std::string squeeze(llvm::StringRef s) {
  std::string out;
  for (char c : s)
    if (!std::isspace(static_cast<unsigned char>(c)))
      out += c;
  return out;
}

/// The main file's [begin, end) of a node, or nothing (in a macro body,
/// another file).
template <typename Node>
std::optional<std::pair<unsigned, unsigned>> rangeOf(const Node *n, const clang::SourceManager &sm,
                                                     const clang::LangOptions &lo) {
  clang::CharSourceRange r = clang::Lexer::makeFileCharRange(
      clang::CharSourceRange::getTokenRange(n->getSourceRange()), sm, lo);
  if (r.isInvalid())
    return std::nullopt;
  auto b = sm.getDecomposedLoc(r.getBegin());
  auto e = sm.getDecomposedLoc(r.getEnd());
  if (b.first != sm.getMainFileID() || e.first != b.first || e.second < b.second)
    return std::nullopt;
  return std::make_pair(b.second, e.second);
}

/// The expression as it is used: without wrappers that do not change its
/// value (cleanups, temporaries, an elidable copy of an lvalue).
const clang::Expr *used(const clang::Expr *e) {
  for (;;) {
    if (const auto *w = llvm::dyn_cast<clang::FullExpr>(e))
      e = w->getSubExpr();
    else if (const auto *m = llvm::dyn_cast<clang::MaterializeTemporaryExpr>(e))
      e = m->getSubExpr();
    else if (const auto *b = llvm::dyn_cast<clang::CXXBindTemporaryExpr>(e))
      e = b->getSubExpr();
    else if (const auto *c = llvm::dyn_cast<clang::CXXConstructExpr>(e);
             c && c->getNumArgs() == 1 && c->getConstructor()->isCopyOrMoveConstructor() &&
             c->getArg(0)->getSourceRange() == c->getSourceRange())
      e = c->getArg(0);
    else if (const auto *i = llvm::dyn_cast<clang::ImplicitCastExpr>(e); i && i->getCastKind() == clang::CK_NoOp)
      e = i->getSubExpr();
    else
      return e;
  }
}

/// Main-file declarations only (headers are not searched).
template <typename Derived> class MainFileVisitor : public clang::RecursiveASTVisitor<Derived> {
public:
  explicit MainFileVisitor(clang::ASTContext &ctx) : ctx_(ctx), sm_(ctx.getSourceManager()) {}
  bool TraverseDecl(clang::Decl *d) {
    if (d && !llvm::isa<clang::TranslationUnitDecl>(d) && d->getBeginLoc().isValid() &&
        !sm_.isInMainFile(sm_.getExpansionLoc(d->getBeginLoc())))
      return true;
    return clang::RecursiveASTVisitor<Derived>::TraverseDecl(d);
  }

protected:
  clang::ASTContext &ctx_;
  const clang::SourceManager &sm_;
};

/// The outermost expression with exactly the selected range.
class Finder : public MainFileVisitor<Finder> {
public:
  Finder(clang::ASTContext &ctx, unsigned begin, unsigned end) : MainFileVisitor(ctx), begin_(begin), end_(end) {}
  bool VisitExpr(clang::Expr *e) {
    auto r = rangeOf(e, sm_, ctx_.getLangOpts());
    if (r && r->first == begin_ && r->second == end_) {
      found = e;
      return false;
    }
    return true;
  }
  const clang::Expr *found = nullptr;

private:
  unsigned begin_, end_;
};

/// Every expression in a statement, and the local variables read only.
class Collector : public clang::RecursiveASTVisitor<Collector> {
public:
  bool VisitExpr(clang::Expr *e) {
    exprs.push_back(e);
    return true;
  }
  bool shouldVisitLambdaBody() const { return true; }
  std::vector<const clang::Expr *> exprs;
};

const char *kNotInBody = "Select an expression inside a function body.";

class Analyzer : public clang::ASTConsumer {
public:
  Analyzer(Analysis &a, unsigned begin, unsigned end, std::string name, const std::string &text)
      : a_(a), begin_(begin), end_(end), name_(std::move(name)), text_(text) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    a_.parsed = true;
    Finder finder(ctx, begin_, end_);
    finder.TraverseAST(ctx);
    if (!finder.found)
      return;
    a_.found = true;
    analyze(ctx, finder.found);
  }

private:
  void analyze(clang::ASTContext &ctx, const clang::Expr *selected) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    const clang::LangOptions &lo = ctx.getLangOpts();
    if (ctx.Idents.get(name_).isKeyword(lo)) {
      a_.refuse = "'" + name_ + "' is a keyword.";
      return;
    }

    // Up to the statement in a block; the expression must be evaluated
    // exactly once each time that statement runs.
    clang::DynTypedNode node = clang::DynTypedNode::create(*selected);
    const clang::Stmt *cur = selected;
    const clang::Stmt *statement = nullptr;
    const clang::CompoundStmt *block = nullptr;
    bool constexprInit = false;
    for (;;) {
      auto parents = ctx.getParents(node);
      if (parents.empty()) {
        a_.refuse = kNotInBody;
        return;
      }
      const clang::DynTypedNode &p = parents[0];
      if (const auto *cs = p.get<clang::CompoundStmt>()) {
        block = cs;
        statement = cur;
        break;
      }
      if (const auto *vd = p.get<clang::VarDecl>()) {
        if (!vd->isLocalVarDecl() && !vd->isImplicit()) {
          a_.refuse = kNotInBody;
          return;
        }
        constexprInit = constexprInit || vd->isConstexpr();
        node = p;
        cur = nullptr;
        continue;
      }
      const auto *s = p.get<clang::Stmt>();
      if (!s) {
        a_.refuse = p.get<clang::Decl>() ? kNotInBody
                                         : "The expression is part of a type (decltype, a template argument); it is "
                                           "not evaluated.";
        return;
      }
      if (std::string why = context(s, cur); !why.empty()) {
        a_.refuse = why;
        return;
      }
      node = p;
      cur = s;
    }
    if (!statement) {
      a_.refuse = kNotInBody;
      return;
    }

    // The value: a copy of a prvalue, a reference to an lvalue.
    const clang::Expr *e = used(selected);
    clang::QualType t = e->getType();
    bool spell = !lo.CPlusPlus11; // no auto: spell the type
    std::string decl;
    if (t.isNull() || t->isVoidType()) {
      a_.refuse = "The expression has no value (its type is void).";
      return;
    }
    if (llvm::isa<clang::InitListExpr>(e->IgnoreImplicit())) {
      a_.refuse = "A braced initializer list cannot be extracted on its own.";
      return;
    }
    if (t->isPlaceholderType() || t->isSpecificBuiltinType(clang::BuiltinType::Overload)) {
      a_.refuse = "The expression is not a value (an overloaded function or a member function name).";
      return;
    }
    clang::PrintingPolicy pp(lo);
    pp.SuppressUnwrittenScope = true;
    auto spelled = [&](clang::QualType q) {
      std::string out;
      llvm::raw_string_ostream os(out);
      q.print(os, pp, name_);
      return out;
    };
    if (e->isTypeDependent()) {
      if (spell) {
        a_.refuse = "The expression's type depends on a template parameter.";
        return;
      }
      decl = "auto &&" + name_;
      a_.warnings["template"] =
          "The expression's type depends on a template parameter, so the variable is a forwarding reference "
          "(auto &&). Check that every instantiation still behaves the same.";
    } else if (e->isPRValue()) {
      if (const auto *tag = t->getAsTagDecl(); spell && tag && !tag->getIdentifier() &&
                                                !tag->getTypedefNameForAnonDecl()) {
        a_.refuse = "The expression's type has no name.";
        return;
      }
      decl = spell ? spelled(t.getUnqualifiedType()) : (constexprInit ? "constexpr auto " : "auto ") + name_;
    } else if (e->isXValue()) {
      a_.refuse = "The expression is an xvalue (for example std::move(x)); a variable would change how it is "
                  "passed on.";
      return;
    } else {
      if (!lo.CPlusPlus) {
        a_.refuse = "The expression is used as an object here (assigned, its address taken or a member accessed); "
                    "in C a variable would be a copy. Select an expression used as a value.";
        return;
      }
      if (e->refersToBitField()) {
        a_.refuse = "The expression is a bit-field, which a reference cannot refer to.";
        return;
      }
      decl = spell ? spelled(ctx.getLValueReferenceType(t))
                   : std::string(t.isConstQualified() ? "const auto &" : "auto &") + name_;
    }

    // Names it uses must be declared before the statement.
    Collector inside;
    inside.TraverseStmt(const_cast<clang::Expr *>(selected));
    auto statementRange = rangeOf(statement, sm, lo);
    if (!statementRange) {
      a_.refuse = "The statement is written by a macro.";
      return;
    }
    for (const clang::Expr *x : inside.exprs)
      if (const auto *ref = llvm::dyn_cast<clang::DeclRefExpr>(x)) {
        clang::SourceLocation at = sm.getFileLoc(ref->getDecl()->getLocation());
        auto d = sm.getDecomposedLoc(at);
        if (d.first == sm.getMainFileID() && statementRange->first <= d.second && d.second < begin_) {
          a_.refuse = "The expression uses '" + ref->getDecl()->getNameAsString() +
                      "', which is declared in the same statement.";
          return;
        }
      }

    // Where the declaration goes.
    unsigned at = statementRange->first;
    unsigned lineStart = at;
    while (lineStart > 0 && text_[lineStart - 1] != '\n')
      --lineStart;
    std::string before = text_.substr(lineStart, at - lineStart);
    a_.ownLine = llvm::StringRef(before).trim().empty();
    a_.insertAt = a_.ownLine ? lineStart : at;
    a_.indent = a_.ownLine ? before : "";
    a_.declaration = decl;

    // Side effects in the statement that are sequenced before the
    // expression now run after it. (Unsequenced ones, such as other function
    // arguments, never had a guaranteed order.)
    std::vector<const void *> chain; // the selection's ancestors up to the statement
    for (clang::DynTypedNode n = clang::DynTypedNode::create(*selected);;) {
      chain.push_back(n.getMemoizationData());
      if (n.get<clang::Stmt>() == statement)
        break;
      auto parents = ctx.getParents(n);
      if (parents.empty())
        break;
      n = parents[0];
    }
    Collector all;
    all.TraverseStmt(const_cast<clang::Stmt *>(statement));
    for (const clang::Expr *x : all.exprs) {
      auto r = rangeOf(x, sm, lo);
      if (!r || (r->first <= begin_ && end_ <= r->second) || (begin_ <= r->first && r->second <= end_))
        continue; // the selection, inside it, or around it
      bool effect = llvm::isa<clang::CallExpr, clang::CXXNewExpr, clang::CXXDeleteExpr, clang::CXXThrowExpr>(x);
      if (const auto *b = llvm::dyn_cast<clang::BinaryOperator>(x))
        effect = b->isAssignmentOp();
      if (const auto *u = llvm::dyn_cast<clang::UnaryOperator>(x))
        effect = u->isIncrementDecrementOp();
      if (const auto *c = llvm::dyn_cast<clang::CXXConstructExpr>(x))
        effect = !c->getConstructor()->isTrivial();
      if (effect && x->HasSideEffects(ctx) && sequencedBefore(ctx, x, chain)) {
        a_.warnings["order"] = "Other side effects in the statement (calls or assignments) run before the "
                               "expression today; the variable is initialized before them. Check that they do not "
                               "change its value.";
        break;
      }
    }

    // Other occurrences in the block, after the declaration.
    std::string want = squeeze(llvm::StringRef(text_).slice(begin_, end_));
    llvm::FoldingSetNodeID id;
    used(selected)->Profile(id, ctx, /*Canonical=*/true);
    bool pure = !e->HasSideEffects(ctx, /*IncludePossibleEffects=*/true) && stable(ctx, selected, block);
    Collector scope;
    scope.TraverseStmt(const_cast<clang::CompoundStmt *>(block));
    std::set<unsigned> taken;
    for (const clang::Expr *x : scope.exprs) {
      auto r = rangeOf(x, sm, lo);
      if (!r || r->first < statementRange->first || (r->first < end_ && begin_ < r->second))
        continue;
      if (taken.count(r->first) || squeeze(llvm::StringRef(text_).slice(r->first, r->second)) != want)
        continue;
      llvm::FoldingSetNodeID other;
      used(x)->Profile(other, ctx, true);
      if (other != id || !evaluatedIn(ctx, x, block))
        continue;
      taken.insert(r->first);
      a_.others.push_back({r->first, r->second, pure});
    }
  }

  /// Why the expression under `parent` (reached through `child`) is not
  /// evaluated exactly once per run of its statement ("" when it is).
  static std::string context(const clang::Stmt *parent, const clang::Stmt *child) {
    const std::string conditional =
        "The expression is evaluated only under a condition here; as a variable it would always be evaluated.";
    const std::string loop = "The expression is evaluated on every loop iteration here; as a variable it would be "
                             "evaluated once.";
    if (const auto *b = llvm::dyn_cast<clang::BinaryOperator>(parent))
      return b->isLogicalOp() && child == b->getRHS() ? conditional : "";
    if (const auto *c = llvm::dyn_cast<clang::AbstractConditionalOperator>(parent))
      return child == c->getCond() || (llvm::isa<clang::BinaryConditionalOperator>(c) &&
                                       child == llvm::cast<clang::BinaryConditionalOperator>(c)->getCommon())
                 ? ""
                 : conditional;
    if (const auto *s = llvm::dyn_cast<clang::IfStmt>(parent))
      return !child || child == s->getCond() || child == s->getInit() ||
                     child == s->getConditionVariableDeclStmt()
                 ? ""
                 : conditional;
    if (const auto *s = llvm::dyn_cast<clang::SwitchStmt>(parent))
      return !child || child == s->getCond() || child == s->getInit() ||
                     child == s->getConditionVariableDeclStmt()
                 ? ""
                 : conditional;
    if (llvm::isa<clang::WhileStmt, clang::DoStmt>(parent))
      return loop;
    if (const auto *s = llvm::dyn_cast<clang::ForStmt>(parent))
      return child == s->getInit() ? "" : loop;
    if (const auto *s = llvm::dyn_cast<clang::CXXForRangeStmt>(parent))
      return child == s->getInit() || child == s->getRangeStmt() ? "" : loop;
    if (llvm::isa<clang::SwitchCase, clang::LabelStmt, clang::AttributedStmt>(parent))
      return "The statement follows a label; put it in braces or extract from another statement.";
    if (llvm::isa<clang::UnaryExprOrTypeTraitExpr, clang::CXXNoexceptExpr>(parent))
      return "The expression is not evaluated here (sizeof, alignof or noexcept).";
    if (const auto *t = llvm::dyn_cast<clang::CXXTypeidExpr>(parent); t && !t->isPotentiallyEvaluated())
      return "The expression is not evaluated here (typeid).";
    if (llvm::isa<clang::AsmStmt>(parent))
      return "The expression is an operand of inline assembly.";
    return "";
  }

  /// Whether `x` is sequenced before the selection, whose ancestors (from
  /// the selection up) are `chain`.
  static bool sequencedBefore(clang::ASTContext &ctx, const clang::Expr *x, const std::vector<const void *> &chain) {
    const void *xChild = x;
    clang::DynTypedNode n = clang::DynTypedNode::create(*x);
    for (;;) {
      auto parents = ctx.getParents(n);
      if (parents.empty())
        return false;
      n = parents[0];
      auto found = std::find(chain.begin(), chain.end(), n.getMemoizationData());
      if (found != chain.end()) {
        if (found == chain.begin())
          return false;
        const void *sChild = *(found - 1);
        bool cxx17 = ctx.getLangOpts().CPlusPlus17;
        if (const auto *b = n.get<clang::BinaryOperator>()) {
          if (b->isCommaOp() || b->isLogicalOp())
            return xChild == b->getLHS();
          if (b->isAssignmentOp())
            return cxx17 && xChild == b->getRHS();
          if (b->getOpcode() == clang::BO_Shl || b->getOpcode() == clang::BO_Shr)
            return cxx17 && xChild == b->getLHS();
          return false;
        }
        if (const auto *o = n.get<clang::CXXOperatorCallExpr>()) {
          auto k = o->getOperator();
          if (o->getNumArgs() == 2 && (k == clang::OO_LessLess || k == clang::OO_GreaterGreater))
            return cxx17 && xChild == o->getArg(0);
          if (o->getNumArgs() == 2 && o->isAssignmentOp())
            return cxx17 && xChild == o->getArg(1);
          if (o->getNumArgs() == 2 && (k == clang::OO_Comma || k == clang::OO_AmpAmp || k == clang::OO_PipePipe))
            return xChild == o->getArg(0);
          return false;
        }
        if (const auto *c = n.get<clang::AbstractConditionalOperator>())
          return xChild == c->getCond();
        if (const auto *c = n.get<clang::CallExpr>())
          return cxx17 && xChild == c->getCallee();
        if (const auto *d = n.get<clang::DeclStmt>()) {
          // An earlier declarator: its initializer is a full-expression.
          int xi = -1, si = -1, i = 0;
          for (const clang::Decl *v : d->decls()) {
            if (v == xChild)
              xi = i;
            if (v == sChild)
              si = i;
            ++i;
          }
          return xi >= 0 && si >= 0 && xi < si;
        }
        if (const auto *s = n.get<clang::IfStmt>())
          return xChild == s->getInit() && sChild != s->getInit();
        if (const auto *s = n.get<clang::SwitchStmt>())
          return xChild == s->getInit() && sChild != s->getInit();
        return false;
      }
      xChild = n.getMemoizationData();
    }
  }

  /// Whether `x` is evaluated where it is written, not in an unevaluated
  /// operand or a lambda inside `block`.
  static bool evaluatedIn(clang::ASTContext &ctx, const clang::Expr *x, const clang::CompoundStmt *block) {
    clang::DynTypedNode node = clang::DynTypedNode::create(*x);
    for (;;) {
      auto parents = ctx.getParents(node);
      if (parents.empty())
        return false;
      const clang::DynTypedNode &p = parents[0];
      if (p.get<clang::CompoundStmt>() == block)
        return true;
      if (p.get<clang::LambdaExpr>() || p.get<clang::UnaryExprOrTypeTraitExpr>() ||
          p.get<clang::CXXNoexceptExpr>() || p.get<clang::CXXTypeidExpr>() ||
          (!p.get<clang::Stmt>() && !p.get<clang::VarDecl>()))
        return false;
      node = p;
    }
  }

  /// Whether every name in the expression is a local variable (or
  /// parameter) that `block`'s function only ever reads, or a constant.
  static bool stable(clang::ASTContext &ctx, const clang::Expr *e, const clang::CompoundStmt *block) {
    Collector names;
    names.TraverseStmt(const_cast<clang::Expr *>(e));
    std::set<const clang::VarDecl *> vars;
    for (const clang::Expr *x : names.exprs) {
      if (llvm::isa<clang::MemberExpr, clang::CXXThisExpr, clang::CallExpr, clang::CXXConstructExpr,
                    clang::LambdaExpr>(x))
        return false;
      const auto *ref = llvm::dyn_cast<clang::DeclRefExpr>(x);
      if (!ref)
        continue;
      if (llvm::isa<clang::EnumConstantDecl>(ref->getDecl()))
        continue;
      const auto *v = llvm::dyn_cast<clang::VarDecl>(ref->getDecl());
      if (!v)
        return false;
      if (v->getType().isConstQualified() && !v->getType()->isReferenceType() && v->hasInit())
        continue;
      if (!v->hasLocalStorage() || v->getType()->isReferenceType() || v->getType().isVolatileQualified())
        return false;
      vars.insert(v);
    }
    if (vars.empty())
      return true;
    // Every use of those variables in the function is a read.
    const clang::Stmt *body = block;
    for (clang::DynTypedNode node = clang::DynTypedNode::create(*block);;) {
      auto parents = ctx.getParents(node);
      if (parents.empty())
        break;
      if (const auto *f = parents[0].get<clang::FunctionDecl>()) {
        body = f->getBody();
        break;
      }
      if (const auto *l = parents[0].get<clang::LambdaExpr>()) {
        body = l->getBody();
        break;
      }
      node = parents[0];
    }
    Collector uses;
    uses.TraverseStmt(const_cast<clang::Stmt *>(body));
    for (const clang::Expr *x : uses.exprs) {
      const auto *ref = llvm::dyn_cast<clang::DeclRefExpr>(x);
      if (!ref || !vars.count(llvm::dyn_cast<clang::VarDecl>(ref->getDecl())))
        continue;
      auto parents = ctx.getParents(*ref);
      const clang::Expr *up = ref;
      while (!parents.empty() && parents[0].get<clang::ParenExpr>()) {
        up = parents[0].get<clang::ParenExpr>();
        parents = ctx.getParents(*up);
      }
      const auto *cast = parents.empty() ? nullptr : parents[0].get<clang::ImplicitCastExpr>();
      if (!cast || cast->getCastKind() != clang::CK_LValueToRValue)
        return false;
    }
    return true;
  }

  Analysis &a_;
  unsigned begin_, end_;
  std::string name_;
  const std::string &text_;
};

/// After extracting: every name `name` refers to the new variable exactly at
/// the replaced places.
class Checker : public clang::ASTConsumer {
public:
  Checker(Check &c, std::string name, unsigned var, std::set<unsigned> replaced)
      : c_(c), name_(std::move(name)), var_(var), replaced_(std::move(replaced)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    c_.parsed = true;
    struct Refs : MainFileVisitor<Refs> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        if (r->getDecl()->getName() == name)
          found.push_back(r);
        return true;
      }
      llvm::StringRef name;
      std::vector<const clang::DeclRefExpr *> found;
    } refs(ctx);
    refs.name = name_;
    refs.TraverseAST(ctx);
    const clang::SourceManager &sm = ctx.getSourceManager();
    auto offset = [&](clang::SourceLocation loc) -> std::optional<unsigned> {
      auto d = sm.getDecomposedLoc(sm.getFileLoc(loc));
      if (d.first != sm.getMainFileID())
        return std::nullopt;
      return d.second;
    };
    std::set<unsigned> seen;
    for (const clang::DeclRefExpr *r : refs.found) {
      auto at = offset(r->getLocation());
      if (!at)
        continue;
      auto decl = offset(r->getDecl()->getLocation());
      bool toNew = decl && *decl == var_;
      if (replaced_.count(*at)) {
        seen.insert(*at);
        if (!toNew)
          c_.clashes.push_back("the extracted expression's place would refer to another '" + name_ + "'");
      } else if (toNew) {
        c_.clashes.push_back("an existing use of '" + name_ + "' would refer to the new variable");
      }
    }
    if (seen.size() != replaced_.size())
      c_.clashes.push_back("'" + name_ + "' would not refer to the new variable everywhere it replaces the "
                           "expression");
  }

private:
  Check &c_;
  std::string name_;
  unsigned var_;
  std::set<unsigned> replaced_;
};

template <typename Make> class Factory : public clang::tooling::FrontendActionFactory {
public:
  explicit Factory(Make make) : make_(std::move(make)) {}
  std::unique_ptr<clang::FrontendAction> create() override {
    struct Action : clang::ASTFrontendAction {
      Make make;
      explicit Action(Make m) : make(std::move(m)) {}
      std::unique_ptr<clang::ASTConsumer> CreateASTConsumer(clang::CompilerInstance &, llvm::StringRef) override {
        return make();
      }
    };
    return std::make_unique<Action>(make_);
  }

private:
  Make make_;
};

struct Task {
  std::string config;
  clang::tooling::CompilationDatabase *db;
};

/// Runs `make()`'s consumer over `file` in `task`; returns the errors.
template <typename Make>
std::vector<Error> run(const Task &task, const std::string &file, const std::vector<Overlay> &overlays, Make make) {
  clang::tooling::ClangTool tool(*task.db, {file}, std::make_shared<clang::PCHContainerOperations>(),
                                 overlayFileSystem(overlays));
  configureTool(tool);
  DiagnosticCollector diags;
  tool.setDiagnosticConsumer(&diags);
  Factory<Make> factory(std::move(make));
  tool.run(&factory);
  std::vector<Error> errors;
  for (const json::Value &v : diags.diagnostics) {
    const json::Object *d = v.getAsObject();
    if (d && d->getString("severity") == "error")
      errors.emplace_back(fileKey(d->getString("path").value_or("")),
                          static_cast<unsigned>(d->getInteger("line").value_or(0)),
                          d->getString("message").value_or("").str());
  }
  return errors;
}

/// One task per configuration (`configs`, else every loaded one, else the
/// fallback database with `driver`).
llvm::Expected<std::vector<Task>> tasksFor(Engine &engine, const json::Object &params,
                                           std::unique_ptr<clang::tooling::CompilationDatabase> &fallback) {
  std::vector<Task> tasks;
  std::vector<std::string> configs;
  if (const json::Array *list = params.getArray("configs"))
    for (const json::Value &v : *list)
      if (auto c = v.getAsString())
        configs.push_back(c->str());
  if (configs.empty())
    configs = engine.configs();
  if (configs.empty()) {
    fallback = fallbackDatabase(params.getString("driver").value_or(""));
    tasks.push_back({"", fallback.get()});
  }
  for (const auto &c : configs) {
    std::string error;
    clang::tooling::CompilationDatabase *db = engine.database(c, "", error);
    if (!db)
      return llvm::createStringError("configuration '" + c + "' has no compile database loaded");
    tasks.push_back({c, db});
  }
  return tasks;
}

json::Object note(const std::string &code, const std::string &severity, const std::string &message,
                  const std::string &path = {}) {
  json::Object n{{"code", code}, {"severity", severity}, {"message", message}};
  if (!path.empty())
    n["path"] = path;
  return n;
}

} // namespace

llvm::Expected<json::Value> planExtractVariable(Engine &engine, const json::Object &params,
                                                const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  auto length = params.getInteger("length");
  std::string name = params.getString("newName").value_or("").str();
  if (file.empty() || !offset || !length)
    return fail("extract/variable needs file, offset and length");
  if (!isIdent(name))
    return fail("'" + name + "' is not a valid identifier");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::string text = fileText(overlays, file);
  unsigned begin = static_cast<unsigned>(std::max<int64_t>(0, *offset));
  unsigned end = static_cast<unsigned>(std::min<int64_t>(text.size(), *offset + std::max<int64_t>(0, *length)));
  while (begin < end && std::isspace(static_cast<unsigned char>(text[begin])))
    ++begin;
  while (end > begin && std::isspace(static_cast<unsigned char>(text[end - 1])))
    --end;
  if (begin == end)
    return fail("Select an expression to extract.");

  // One task per configuration.
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto planned = tasksFor(engine, params, fallback);
  if (!planned)
    return planned.takeError();
  std::vector<Task> tasks = std::move(*planned);

  // Before: what every configuration says about the selection.
  std::vector<Analysis> analyses(tasks.size());
  for (size_t i = 0; i < tasks.size() && !cancelled; ++i) {
    Analysis &a = analyses[i];
    a.errors = run(tasks[i], file, overlays,
                   [&] { return std::make_unique<Analyzer>(a, begin, end, name, text); });
  }
  if (cancelled)
    return fail("cancelled");
  const Analysis *primary = nullptr;
  for (const auto &a : analyses) {
    if (!a.refuse.empty())
      return fail("Cannot extract: " + a.refuse);
    if (a.found && !primary)
      primary = &a;
  }
  if (!primary) {
    bool parsed = std::any_of(analyses.begin(), analyses.end(), [](const Analysis &a) { return a.parsed; });
    return fail(parsed ? "Select a whole expression to extract." : "the file could not be parsed");
  }

  // The edits: the declaration, the selection, the other occurrences (safe
  // only when every configuration says so).
  std::string newline = text.find("\r\n") != std::string::npos ? "\r\n" : "\n";
  std::string initializer = text.substr(begin, end - begin);
  std::string declaration = primary->declaration + " = " + initializer + ";";
  std::string inserted =
      primary->ownLine ? primary->indent + declaration + newline : declaration + " ";
  struct Edit {
    unsigned offset, length;
    std::string text, kind;
    bool selected;
  };
  std::vector<Edit> edits{{primary->insertAt, 0, inserted, "code", true},
                          {begin, end - begin, name, "code", true}};
  std::map<std::string, std::string> warnings;
  size_t unsafe = 0;
  for (const Other &o : primary->others) {
    bool safe = o.safe;
    for (const auto &a : analyses)
      if (a.found && std::none_of(a.others.begin(), a.others.end(),
                                  [&](const Other &x) { return x.begin == o.begin && x.safe; }))
        safe = false;
    unsafe += !safe;
    edits.push_back({o.begin, o.end - o.begin, name, "occurrence", safe});
  }
  std::sort(edits.begin(), edits.end(), [](const Edit &a, const Edit &b) {
    return a.offset < b.offset || (a.offset == b.offset && a.length < b.length);
  });
  for (const auto &a : analyses)
    warnings.insert(a.warnings.begin(), a.warnings.end());
  if (unsafe)
    warnings["occurrences"] =
        std::to_string(unsafe) + " other occurrence" + (unsafe == 1 ? "" : "s") +
        " of the expression may have a different value there (calls, members, or variables that change), so " +
        (unsafe == 1 ? "it is" : "they are") + " not replaced unless you check " + (unsafe == 1 ? "it." : "them.");

  // After: the text with the selected edits, checked in every configuration.
  std::string after;
  std::set<unsigned> replaced;
  unsigned var = 0, at = 0;
  for (const Edit &e : edits) {
    if (!e.selected)
      continue;
    after.append(text, at, e.offset - at);
    if (e.length == 0) {
      size_t nameAt = e.text.find(primary->declaration) + primary->declaration.rfind(name);
      var = static_cast<unsigned>(after.size() + nameAt);
    } else {
      replaced.insert(static_cast<unsigned>(after.size()));
    }
    after += e.text;
    at = e.offset + e.length;
  }
  after.append(text, at, std::string::npos);
  std::vector<Overlay> afterOverlays = overlays;
  auto own = std::find_if(afterOverlays.begin(), afterOverlays.end(),
                          [&](const Overlay &o) { return fileKey(o.path) == fileKey(file); });
  if (own != afterOverlays.end())
    own->text = after;
  else
    afterOverlays.push_back({file, after});

  json::Array notes;
  std::set<std::string> reported;
  bool clash = false;
  for (size_t i = 0; i < tasks.size() && !cancelled; ++i) {
    if (!analyses[i].parsed)
      continue;
    Check c;
    std::vector<Error> errors =
        run(tasks[i], file, afterOverlays, [&] { return std::make_unique<Checker>(c, name, var, replaced); });
    if (!clash && !c.clashes.empty()) {
      clash = true;
      notes.push_back(note("clash", "blocker",
                           "'" + name + "' cannot be used here: " + c.clashes.front() + ". Choose another name.",
                           file));
    }
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[f, line, msg] : analyses[i].errors)
      old.insert({f, msg});
    for (const auto &[f, line, msg] : errors) {
      auto found = old.find({f, msg});
      if (found != old.end()) {
        old.erase(found);
        continue;
      }
      std::string where = llvm::sys::path::filename(f).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(where).second)
        notes.push_back(note("newError", "warning", "After extracting: " + where, file));
    }
  }
  if (cancelled)
    return fail("cancelled");
  if (!reported.empty() && !clash)
    notes.push_back(note("compile", "blocker",
                         "The extracted code does not compile (" + *reported.begin() + ").", file));
  for (const auto &[code, message] : warnings)
    notes.push_back(note(code, "warning", message, file));

  json::Array editList;
  for (const Edit &e : edits)
    editList.push_back(json::Object{{"path", file},
                                    {"offset", static_cast<int64_t>(e.offset)},
                                    {"length", static_cast<int64_t>(e.length)},
                                    {"newText", e.text},
                                    {"kind", e.kind},
                                    {"selected", e.selected}});
  json::Array parses;
  for (size_t i = 0; i < tasks.size(); ++i)
    parses.push_back(json::Object{{"config", tasks[i].config},
                                  {"file", file},
                                  {"ok", analyses[i].parsed},
                                  {"errors", static_cast<int64_t>(analyses[i].errors.size())}});
  return json::Object{
      {"symbol", json::Object{{"name", name}, {"newName", name}, {"kind", "variable"}, {"declarations", json::Array{file}}}},
      {"edits", std::move(editList)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
  };
}

namespace {

/// Every statement under a node (lambda bodies included).
class Statements : public clang::RecursiveASTVisitor<Statements> {
public:
  bool VisitStmt(clang::Stmt *s) {
    all.push_back(s);
    return true;
  }
  bool shouldVisitLambdaBody() const { return true; }
  std::vector<const clang::Stmt *> all;
};

/// What one configuration says about the selected statements.
struct FunctionAnalysis {
  bool parsed = false;
  bool found = false;
  std::string refuse;
  std::map<std::string, std::string> warnings;
  unsigned insertAt = 0;      // the new function goes here
  std::string function;       // its text, a blank line included
  unsigned nameInFunction = 0; // the name's offset in `function`
  std::string call;           // replaces the selection
  unsigned nameInCall = 0;
  std::vector<std::pair<unsigned, std::string>> includes; // offset, text
  std::vector<Error> errors;
};

std::string indentOf(const std::string &text, unsigned offset) {
  unsigned start = offset;
  while (start > 0 && text[start - 1] != '\n')
    --start;
  unsigned end = start;
  while (end < text.size() && (text[end] == ' ' || text[end] == '\t'))
    ++end;
  return text.substr(start, end - start);
}

unsigned lineStartOf(const std::string &text, unsigned offset) {
  while (offset > 0 && text[offset - 1] != '\n')
    --offset;
  return offset;
}

/// Whether a type names something declared inside a function.
bool localType(clang::QualType t) {
  for (int guard = 0; !t.isNull() && guard < 16; ++guard) {
    t = t.getNonReferenceType();
    if (const auto *td = t->getAs<clang::TypedefType>())
      if (td->getDecl()->getDeclContext()->isFunctionOrMethod())
        return true;
    if (const clang::TagDecl *tag = t->getAsTagDecl())
      if (tag->getDeclContext()->isFunctionOrMethod())
        return true;
    if (t->isPointerType())
      t = t->getPointeeType();
    else if (const clang::ArrayType *a = t->getAsArrayTypeUnsafe())
      t = a->getElementType();
    else
      break;
  }
  return false;
}

class FunctionAnalyzer : public clang::ASTConsumer {
public:
  FunctionAnalyzer(FunctionAnalysis &a, unsigned begin, unsigned end, std::string name, const std::string &text)
      : a_(a), begin_(begin), end_(end), name_(std::move(name)), text_(text) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    a_.parsed = true;
    ctx_ = &ctx;
    sm_ = &ctx.getSourceManager();
    lo_ = &ctx.getLangOpts();
    // The innermost block whose consecutive statements are the selection.
    struct Blocks : MainFileVisitor<Blocks> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitCompoundStmt(clang::CompoundStmt *cs) {
        size_t i = 0, first = SIZE_MAX, last = SIZE_MAX;
        for (const clang::Stmt *c : cs->body()) {
          auto r = owner->statementRange(c);
          if (r && r->first == owner->begin_)
            first = i;
          if (r && first != SIZE_MAX && (r->second == owner->end_ || owner->withoutSemicolon(*r) == owner->end_))
            last = i;
          ++i;
        }
        if (first != SIZE_MAX && last != SIZE_MAX) {
          block = cs;
          from = first;
          to = last;
        }
        return true;
      }
      FunctionAnalyzer *owner = nullptr;
      const clang::CompoundStmt *block = nullptr;
      size_t from = 0, to = 0;
    } blocks(ctx);
    blocks.owner = this;
    blocks.TraverseAST(ctx);
    if (!blocks.block)
      return;
    a_.found = true;
    analyze(blocks.block, blocks.from, blocks.to);
  }

  /// A statement's range with its `;`.
  std::optional<std::pair<unsigned, unsigned>> statementRange(const clang::Stmt *st) const {
    auto r = rangeOf(st, *sm_, *lo_);
    if (!r)
      return r;
    unsigned e = r->second;
    while (e < text_.size() && (text_[e] == ' ' || text_[e] == '\t'))
      ++e;
    if (e < text_.size() && text_[e] == ';' && !llvm::isa<clang::CompoundStmt>(st))
      r->second = e + 1;
    return r;
  }
  unsigned withoutSemicolon(std::pair<unsigned, unsigned> r) const {
    return r.second > r.first && text_[r.second - 1] == ';' ? r.second - 1 : r.second;
  }

private:
  bool inside(clang::SourceLocation loc) const {
    auto d = sm_->getDecomposedLoc(sm_->getFileLoc(loc));
    return d.first == sm_->getMainFileID() && begin_ <= d.second && d.second < end_;
  }
  unsigned offsetOf(clang::SourceLocation loc) const { return sm_->getDecomposedLoc(sm_->getFileLoc(loc)).second; }

  /// Whether the variable named by `e` may be changed (or escape) there.
  bool written(const clang::Expr *e) const {
    const clang::Expr *cur = e;
    for (;;) {
      auto ps = ctx_->getParents(*cur);
      if (ps.empty())
        return true;
      const clang::DynTypedNode &p = ps[0];
      if (const auto *pe = p.get<clang::ParenExpr>()) {
        cur = pe;
        continue;
      }
      if (const auto *ic = p.get<clang::ImplicitCastExpr>()) {
        auto k = ic->getCastKind();
        if ((k == clang::CK_NoOp || k == clang::CK_DerivedToBase || k == clang::CK_UncheckedDerivedToBase) &&
            ic->isGLValue()) {
          cur = ic;
          continue;
        }
        return false; // read (lvalue-to-rvalue, decay, conversions)
      }
      if (const auto *m = p.get<clang::MemberExpr>()) {
        if (m->isArrow())
          return false;
        cur = m;
        continue;
      }
      if (const auto *a = p.get<clang::ArraySubscriptExpr>()) {
        cur = a;
        continue;
      }
      if (const auto *u = p.get<clang::UnaryOperator>())
        return u->isIncrementDecrementOp() || u->getOpcode() == clang::UO_AddrOf;
      if (const auto *b = p.get<clang::BinaryOperator>())
        return b->isAssignmentOp() ? b->getLHS() == cur : b->getOpcode() != clang::BO_Comma;
      if (const auto *mc = p.get<clang::CXXMemberCallExpr>()) {
        const clang::CXXMethodDecl *md = mc->getMethodDecl();
        return !md || !md->isConst();
      }
      auto byRef = [](clang::QualType t) {
        return t->isRValueReferenceType() || (t->isLValueReferenceType() && !t.getNonReferenceType().isConstQualified());
      };
      if (const auto *call = p.get<clang::CallExpr>()) {
        const clang::FunctionDecl *f = call->getDirectCallee();
        if (!f)
          return true;
        unsigned shift = 0;
        if (const auto *op = llvm::dyn_cast<clang::CXXOperatorCallExpr>(call);
            op && llvm::isa<clang::CXXMethodDecl>(f)) {
          if (call->getNumArgs() > 0 && call->getArg(0) == cur)
            return !llvm::cast<clang::CXXMethodDecl>(f)->isConst();
          shift = 1;
        }
        for (unsigned i = shift; i < call->getNumArgs(); ++i)
          if (call->getArg(i) == cur)
            return i - shift < f->getNumParams() ? byRef(f->getParamDecl(i - shift)->getType()) : true;
        return true; // the callee itself
      }
      if (const auto *c = p.get<clang::CXXConstructExpr>()) {
        for (unsigned i = 0; i < c->getNumArgs(); ++i)
          if (c->getArg(i) == cur)
            return i < c->getConstructor()->getNumParams() ? byRef(c->getConstructor()->getParamDecl(i)->getType())
                                                          : true;
        return true;
      }
      if (const auto *vd = p.get<clang::VarDecl>()) {
        // A range-for's range: written when the loop variable is a reference
        // that can change the elements.
        if (vd->isImplicit())
          for (const auto &dsNode : ctx_->getParents(*vd))
            if (const auto *ds = dsNode.get<clang::DeclStmt>())
              for (const auto &forNode : ctx_->getParents(*ds))
                if (const auto *fr = forNode.get<clang::CXXForRangeStmt>(); fr && fr->getRangeStmt() == ds)
                  return byRef(fr->getLoopVariable()->getType());
        return byRef(vd->getType());
      }
      return true;
    }
  }

  void analyze(const clang::CompoundStmt *block, size_t from, size_t to) {
    clang::ASTContext &ctx = *ctx_;
    const clang::SourceManager &sm = *sm_;
    const clang::LangOptions &lo = *lo_;
    if (ctx.Idents.get(name_).isKeyword(lo)) {
      a_.refuse = "'" + name_ + "' is a keyword.";
      return;
    }
    std::vector<const clang::Stmt *> selected(block->body_begin() + from, block->body_begin() + to + 1);

    // The enclosing function, and the declaration the new function goes before.
    const clang::FunctionDecl *fn = nullptr;
    const clang::LambdaExpr *lambda = nullptr;
    const clang::Decl *top = nullptr;
    for (clang::DynTypedNode n = clang::DynTypedNode::create(*block);;) {
      auto ps = ctx.getParents(n);
      if (ps.empty())
        break;
      n = ps[0];
      if (const auto *l = n.get<clang::LambdaExpr>(); l && !fn && !lambda)
        lambda = l;
      if (const auto *f = n.get<clang::FunctionDecl>(); f && !fn && !lambda)
        fn = f;
      if (const auto *d = n.get<clang::Decl>()) {
        const clang::DeclContext *dc = d->getDeclContext();
        if (dc && (llvm::isa<clang::TranslationUnitDecl, clang::NamespaceDecl, clang::LinkageSpecDecl>(dc)) &&
            !llvm::isa<clang::TranslationUnitDecl>(d))
          top = d;
      }
    }
    if (!top || (!fn && !lambda)) {
      a_.refuse = "Select statements inside a function body.";
      return;
    }
    if (const auto *t = clang::DynTypedNode::create(*top).get<clang::FunctionDecl>())
      if (const auto *tmpl = t->getDescribedFunctionTemplate())
        top = tmpl;
    if ((fn && fn->isDependentContext()) || (lambda && lambda->getCallOperator()->isDependentContext())) {
      a_.refuse = "The selection is in a template; extracting from templates is not supported yet.";
      return;
    }

    // What the selection does.
    Statements st;
    for (const clang::Stmt *x : selected)
      st.TraverseStmt(const_cast<clang::Stmt *>(x));
    auto owner = [&](const clang::Stmt *x) -> const void * {
      // The selected statement, loop, switch or lambda a statement belongs to.
      for (clang::DynTypedNode n = clang::DynTypedNode::create(*x);;) {
        auto ps = ctx.getParents(n);
        if (ps.empty())
          return nullptr;
        n = ps[0];
        if (n.get<clang::LambdaExpr>())
          return n.getMemoizationData();
        if (const auto *s2 = n.get<clang::Stmt>(); s2 && inside(s2->getBeginLoc()) &&
                                                  llvm::isa<clang::ForStmt, clang::WhileStmt, clang::DoStmt,
                                                            clang::CXXForRangeStmt, clang::SwitchStmt>(s2))
          return s2;
        if (std::find(selected.begin(), selected.end(), n.get<clang::Stmt>()) != selected.end())
          return nullptr;
      }
    };
    auto inLambda = [&](const clang::Stmt *x) {
      for (clang::DynTypedNode n = clang::DynTypedNode::create(*x);;) {
        auto ps = ctx.getParents(n);
        if (ps.empty())
          return false;
        n = ps[0];
        if (n.get<clang::LambdaExpr>() || n.get<clang::BlockExpr>())
          return true;
        if (n.get<clang::CompoundStmt>() == block)
          return false;
      }
    };
    std::vector<const clang::ReturnStmt *> returns;
    std::map<const clang::VarDecl *, bool> inputs; // → written
    std::vector<const clang::VarDecl *> order;
    std::map<const clang::VarDecl *, std::vector<unsigned>> uses;
    for (const clang::Stmt *x : st.all) {
      if (llvm::isa<clang::CXXThisExpr>(x)) {
        a_.refuse = "The selection uses members (this); extracting it to a member function is not supported yet.";
        return;
      }
      if (llvm::isa<clang::PredefinedExpr>(x)) {
        a_.refuse = "The selection uses __func__ (or __FUNCTION__), whose value would change.";
        return;
      }
      if (llvm::isa<clang::GotoStmt, clang::IndirectGotoStmt, clang::LabelStmt>(x)) {
        a_.refuse = "The selection contains goto or a label.";
        return;
      }
      if (llvm::isa<clang::CoreturnStmt, clang::CoawaitExpr, clang::CoyieldExpr>(x)) {
        a_.refuse = "The selection is part of a coroutine.";
        return;
      }
      if (llvm::isa<clang::VAArgExpr>(x)) {
        a_.refuse = "The selection reads variadic arguments.";
        return;
      }
      if (llvm::isa<clang::BreakStmt, clang::ContinueStmt>(x) && !owner(x)) {
        a_.refuse = "The selection contains break or continue for a loop or switch outside it.";
        return;
      }
      if (llvm::isa<clang::SwitchCase>(x) && !owner(x)) {
        a_.refuse = "The selection contains a case label of a switch outside it.";
        return;
      }
      if (const auto *r = llvm::dyn_cast<clang::ReturnStmt>(x); r && !inLambda(r))
        returns.push_back(r);
      if (const auto *ds = llvm::dyn_cast<clang::DeclStmt>(x))
        for (const clang::Decl *d : ds->decls())
          if (const auto *v = llvm::dyn_cast<clang::VarDecl>(d); v && v->isStaticLocal()) {
            a_.refuse = "The selection declares a static local variable ('" + v->getNameAsString() + "').";
            return;
          }
      if (const auto *l = llvm::dyn_cast<clang::LambdaExpr>(x))
        for (const clang::LambdaCapture &c : l->captures())
          if (c.capturesVariable() && c.getCaptureKind() == clang::LCK_ByRef)
            if (const auto *v = llvm::dyn_cast<clang::VarDecl>(c.getCapturedVar()); v && !inside(v->getLocation()))
              inputs[v] = true;
      const auto *ref = llvm::dyn_cast<clang::DeclRefExpr>(x);
      if (!ref)
        continue;
      const auto *v = llvm::dyn_cast<clang::VarDecl>(ref->getDecl());
      if (!v || inside(v->getLocation()) || !(v->hasLocalStorage() || v->isStaticLocal()))
        continue;
      if (localType(v->getType())) {
        a_.refuse = "'" + v->getNameAsString() + "' has a type declared inside the function.";
        return;
      }
      if (!inputs.count(v))
        order.push_back(v);
      bool w = v->getType()->isArrayType() ? false : written(ref);
      inputs[v] = inputs[v] || w;
      uses[v].push_back(offsetOf(ref->getLocation()));
    }
    for (const auto &[v, w] : inputs)
      if (std::find(order.begin(), order.end(), v) == order.end())
        order.push_back(v); // captured by reference only

    // Variables declared in the selection and used after it.
    const clang::Stmt *body = fn ? fn->getBody() : lambda->getBody();
    Statements after;
    after.TraverseStmt(const_cast<clang::Stmt *>(body));
    std::vector<const clang::VarDecl *> escaping;
    for (const clang::Stmt *x : after.all)
      if (const auto *ref = llvm::dyn_cast<clang::DeclRefExpr>(x))
        if (const auto *v = llvm::dyn_cast<clang::VarDecl>(ref->getDecl());
            v && inside(v->getLocation()) && offsetOf(ref->getLocation()) >= end_ &&
            std::find(escaping.begin(), escaping.end(), v) == escaping.end())
          escaping.push_back(v);
    if (escaping.size() > 1) {
      std::string names;
      for (const auto *v : escaping)
        names += (names.empty() ? "'" : ", '") + v->getNameAsString() + "'";
      a_.refuse = "Several variables declared in the selection (" + names +
                  ") are used after it; declare them before the selection.";
      return;
    }
    const clang::VarDecl *result = escaping.empty() ? nullptr : escaping.front();
    if (result && (result->getType()->isReferenceType() || result->getType()->isArrayType() ||
                   localType(result->getType()))) {
      a_.refuse = "'" + result->getNameAsString() + "', declared in the selection and used after it, cannot be "
                  "returned (a reference, an array or a local type).";
      return;
    }
    if (result) {
      // Only a declaration of the selection's own block can be returned.
      bool top = false;
      for (const clang::Stmt *x : selected)
        if (const auto *ds = llvm::dyn_cast<clang::DeclStmt>(x))
          for (const clang::Decl *d : ds->decls())
            top = top || d == result;
      if (!top) {
        a_.refuse = "'" + result->getNameAsString() + "' is declared in a nested block of the selection.";
        return;
      }
    }

    // How the function returns.
    bool tail = static_cast<const clang::Stmt *>(block) == body && to + 1 == block->size();
    clang::QualType fnReturn = fn ? fn->getReturnType() : lambda->getCallOperator()->getReturnType();
    bool voidFn = fnReturn->isVoidType();
    enum { Plain, Value, Tail, VoidEarly, OptionalEarly } mode = Plain;
    if (result && !returns.empty()) {
      a_.refuse = "The selection both returns and declares '" + result->getNameAsString() + "', used after it.";
      return;
    }
    if (result)
      mode = Value;
    else if (tail && (!returns.empty() || !voidFn))
      mode = Tail;
    else if (!returns.empty())
      mode = voidFn ? VoidEarly : OptionalEarly;
    if (!returns.empty() && lambda) {
      a_.refuse = "The selection returns from a lambda.";
      return;
    }
    if (mode == Tail && !voidFn &&
        !llvm::isa<clang::ReturnStmt, clang::CXXThrowExpr>(selected.back())) {
      a_.refuse = "The selection can reach its end without returning a value.";
      return;
    }
    if (mode == OptionalEarly && (!lo.CPlusPlus17 || fnReturn->isReferenceType())) {
      a_.refuse = lo.CPlusPlus17 ? "The selection returns a reference from the middle of the function."
                                 : "The selection returns a value from the middle of the function; that needs "
                                   "std::optional (C++17).";
      return;
    }

    // Parameters.
    clang::PrintingPolicy pp(lo);
    pp.SuppressUnwrittenScope = true;
    auto print = [&](clang::QualType t, const std::string &name) {
      std::string out;
      llvm::raw_string_ostream os(out);
      t.print(os, pp, name);
      return out;
    };
    std::vector<std::string> params, args;
    struct Rewrite {
      unsigned offset, length;
      std::string text;
    };
    std::vector<Rewrite> rewrites;
    for (const clang::VarDecl *v : order) {
      std::string n = v->getNameAsString();
      clang::QualType t = v->getType();
      bool w = inputs[v];
      if (t->isDependentType()) {
        a_.refuse = "'" + n + "' has a type that depends on a template parameter.";
        return;
      }
      if (t->isReferenceType()) {
        params.push_back(print(t, n));
        args.push_back(n);
      } else if (t->isArrayType()) {
        params.push_back(lo.CPlusPlus ? print(ctx.getLValueReferenceType(t), n) : print(ctx.getArrayDecayedType(t), n));
        args.push_back(n);
      } else if (w && lo.CPlusPlus) {
        params.push_back(print(ctx.getLValueReferenceType(t), n));
        args.push_back(n);
      } else if (w) {
        params.push_back(print(ctx.getPointerType(t), n));
        args.push_back("&" + n);
        for (unsigned at : uses[v])
          rewrites.push_back({at, static_cast<unsigned>(n.size()), "(*" + n + ")"});
      } else if (lo.CPlusPlus && t->isRecordType()) {
        params.push_back(print(ctx.getLValueReferenceType(t.withConst()), n));
        args.push_back(n);
      } else {
        params.push_back(print(t, n));
        args.push_back(n);
      }
    }
    for (const clang::ReturnStmt *r : returns)
      if (mode == VoidEarly && !r->getRetValue())
        rewrites.push_back({offsetOf(r->getBeginLoc()), 6, lo.CPlusPlus ? "return true" : "return 1"});

    // The body: the selection, rewritten and re-indented.
    std::string bodyText;
    {
      unsigned at = begin_;
      std::sort(rewrites.begin(), rewrites.end(), [](const Rewrite &a, const Rewrite &b) { return a.offset < b.offset; });
      for (const Rewrite &r : rewrites) {
        if (r.offset < at || r.offset + r.length > end_)
          continue;
        bodyText.append(text_, at, r.offset - at);
        bodyText += r.text;
        at = r.offset + r.length;
      }
      bodyText.append(text_, at, end_ - at);
    }
    std::string newline = text_.find("\r\n") != std::string::npos ? "\r\n" : "\n";
    unsigned topBegin = offsetOf(top->getBeginLoc());
    std::string fnIndent = indentOf(text_, topBegin);
    std::string selIndent = indentOf(text_, begin_);
    std::string unit = "  ";
    if (const auto *b = llvm::dyn_cast_or_null<clang::CompoundStmt>(body); b && !b->body_empty()) {
      std::string first = indentOf(text_, offsetOf((*b->body_begin())->getBeginLoc()));
      std::string outer = indentOf(text_, offsetOf(b->getLBracLoc()));
      if (first.size() > outer.size() && first.compare(0, outer.size(), outer) == 0)
        unit = first.substr(outer.size());
    }
    std::string inner = fnIndent + unit;
    std::string reindented;
    {
      llvm::SmallVector<llvm::StringRef, 16> lines;
      llvm::StringRef(bodyText).split(lines, '\n');
      for (size_t i = 0; i < lines.size(); ++i) {
        llvm::StringRef line = lines[i].rtrim("\r");
        if (i > 0 && line.starts_with(selIndent))
          line = line.drop_front(selIndent.size());
        reindented += (line.trim().empty() ? std::string() : inner + line.str()) + newline;
      }
    }
    std::string returnType;
    switch (mode) {
    case Plain:
      returnType = "void";
      break;
    case Value:
      returnType = print(result->getType().getUnqualifiedType(), "");
      reindented += inner + "return " + result->getNameAsString() + ";" + newline;
      break;
    case Tail:
      returnType = print(fnReturn, "");
      break;
    case VoidEarly:
      returnType = lo.CPlusPlus ? "bool" : "int";
      reindented += inner + (lo.CPlusPlus ? "return false;" : "return 0;") + newline;
      break;
    case OptionalEarly:
      returnType = "std::optional<" + print(fnReturn.getUnqualifiedType(), "") + ">";
      reindented += inner + "return std::nullopt;" + newline;
      break;
    }
    if (localType(fnReturn) && (mode == Tail || mode == OptionalEarly)) {
      a_.refuse = "The function returns a type declared inside it.";
      return;
    }
    std::string paramList;
    for (const auto &p : params)
      paramList += (paramList.empty() ? "" : ", ") + p;
    if (paramList.empty() && !lo.CPlusPlus)
      paramList = "void";
    std::string head = fnIndent + "static " + returnType + " ";
    a_.nameInFunction = static_cast<unsigned>(head.size());
    a_.function = head + name_ + "(" + paramList + ") {" + newline + reindented + fnIndent + "}" + newline + newline;

    // Before the enclosing declaration and the comments directly above it.
    unsigned insert = lineStartOf(text_, topBegin);
    for (;;) {
      if (insert == 0)
        break;
      unsigned prevStart = lineStartOf(text_, insert - 1);
      llvm::StringRef prev = llvm::StringRef(text_).slice(prevStart, insert).trim();
      if (prev.starts_with("//") || prev.starts_with("/*") || prev.starts_with("*") || prev.ends_with("*/") ||
          prev.starts_with("template")) {
        insert = prevStart;
        continue;
      }
      break;
    }
    a_.insertAt = insert;

    // The call.
    std::string argList;
    for (const auto &x : args)
      argList += (argList.empty() ? "" : ", ") + x;
    std::string callExpr = name_ + "(" + argList + ")";
    std::string prefix;
    switch (mode) {
    case Plain:
      a_.call = callExpr + ";";
      break;
    case Value:
      prefix = print(result->getType(), result->getNameAsString()) + " = ";
      a_.call = prefix + callExpr + ";";
      break;
    case Tail:
      prefix = voidFn ? "" : "return ";
      a_.call = prefix + callExpr + ";";
      break;
    case VoidEarly:
      prefix = "if (";
      a_.call = prefix + callExpr + ")" + newline + selIndent + unit + "return;";
      break;
    case OptionalEarly:
      prefix = "if (auto extracted = ";
      a_.call = prefix + callExpr + ")" + newline + selIndent + unit + "return *extracted;";
      break;
    }
    a_.nameInCall = static_cast<unsigned>(prefix.size());
    if (mode == OptionalEarly && text_.find("<optional>") == std::string::npos) {
      // After the last #include at the top, else at the start.
      unsigned at = 0;
      for (size_t p = text_.find("#include"); p != std::string::npos && p < topBegin;
           p = text_.find("#include", p + 1))
        if (p == lineStartOf(text_, static_cast<unsigned>(p)))
          at = static_cast<unsigned>(std::min(text_.find('\n', p), text_.size() - 1) + 1);
      a_.includes.push_back({at, "#include <optional>" + newline});
    }
  }

  FunctionAnalysis &a_;
  unsigned begin_, end_;
  std::string name_;
  const std::string &text_;
  clang::ASTContext *ctx_ = nullptr;
  const clang::SourceManager *sm_ = nullptr;
  const clang::LangOptions *lo_ = nullptr;
};

/// After extracting: the call is the only use of the new function, and it
/// calls it.
class FunctionChecker : public clang::ASTConsumer {
public:
  FunctionChecker(Check &c, std::string name, unsigned decl, unsigned call)
      : c_(c), name_(std::move(name)), decl_(decl), call_(call) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    c_.parsed = true;
    struct Refs : MainFileVisitor<Refs> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        if (r->getNameInfo().getAsString() == name)
          found.push_back(r);
        return true;
      }
      std::string name;
      std::vector<const clang::DeclRefExpr *> found;
    } refs(ctx);
    refs.name = name_;
    refs.TraverseAST(ctx);
    const clang::SourceManager &sm = ctx.getSourceManager();
    auto offset = [&](clang::SourceLocation loc) -> std::optional<unsigned> {
      auto d = sm.getDecomposedLoc(sm.getFileLoc(loc));
      if (d.first != sm.getMainFileID())
        return std::nullopt;
      return d.second;
    };
    bool called = false;
    for (const clang::DeclRefExpr *r : refs.found) {
      auto at = offset(r->getLocation());
      auto decl = offset(r->getDecl()->getLocation());
      bool toNew = decl && *decl == decl_;
      if (at && *at == call_) {
        called = toNew;
        if (!toNew)
          c_.clashes.push_back("the call would call another '" + name_ + "'");
      } else if (toNew) {
        c_.clashes.push_back("an existing call of '" + name_ + "' would call the new function");
      }
    }
    if (!called && c_.clashes.empty())
      c_.clashes.push_back("the call would not call the new function");
  }

private:
  Check &c_;
  std::string name_;
  unsigned decl_, call_;
};

} // namespace

llvm::Expected<json::Value> planExtractFunction(Engine &engine, const json::Object &params,
                                                const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  auto length = params.getInteger("length");
  std::string name = params.getString("newName").value_or("").str();
  if (file.empty() || !offset || !length)
    return fail("extract/function needs file, offset and length");
  if (!isIdent(name))
    return fail("'" + name + "' is not a valid identifier");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::string text = fileText(overlays, file);
  unsigned begin = static_cast<unsigned>(std::max<int64_t>(0, *offset));
  unsigned end = static_cast<unsigned>(std::min<int64_t>(text.size(), *offset + std::max<int64_t>(0, *length)));
  while (begin < end && std::isspace(static_cast<unsigned char>(text[begin])))
    ++begin;
  while (end > begin && std::isspace(static_cast<unsigned char>(text[end - 1])))
    --end;
  if (begin == end)
    return fail("Select the statements to extract.");

  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto planned = tasksFor(engine, params, fallback);
  if (!planned)
    return planned.takeError();
  std::vector<Task> tasks = std::move(*planned);

  std::vector<FunctionAnalysis> analyses(tasks.size());
  for (size_t i = 0; i < tasks.size() && !cancelled; ++i) {
    FunctionAnalysis &a = analyses[i];
    a.errors = run(tasks[i], file, overlays,
                   [&] { return std::make_unique<FunctionAnalyzer>(a, begin, end, name, text); });
  }
  if (cancelled)
    return fail("cancelled");
  const FunctionAnalysis *primary = nullptr;
  for (const auto &a : analyses) {
    if (!a.refuse.empty())
      return fail("Cannot extract: " + a.refuse);
    if (a.found && !primary)
      primary = &a;
  }
  if (!primary) {
    bool parsed = std::any_of(analyses.begin(), analyses.end(), [](const FunctionAnalysis &a) { return a.parsed; });
    return fail(parsed ? "Select whole statements of one block (Extract Variable takes an expression)."
                       : "the file could not be parsed");
  }
  std::map<std::string, std::string> warnings;
  for (const auto &a : analyses) {
    warnings.insert(a.warnings.begin(), a.warnings.end());
    if (a.found && (a.function != primary->function || a.call != primary->call))
      warnings["configs"] = "The configurations see the selection differently (other types or variables); the "
                            "function is written for '" + tasks[&*primary - analyses.data()].config + "'.";
  }

  struct Edit {
    unsigned offset, length;
    std::string text;
  };
  std::vector<Edit> edits;
  for (const auto &[at, inc] : primary->includes)
    edits.push_back({at, 0, inc});
  edits.push_back({primary->insertAt, 0, primary->function});
  edits.push_back({begin, end - begin, primary->call});
  std::stable_sort(edits.begin(), edits.end(), [](const Edit &a, const Edit &b) { return a.offset < b.offset; });

  // After: where the new function's name and the call are.
  std::string after;
  unsigned declAt = 0, callAt = 0, at = 0;
  for (const Edit &e : edits) {
    after.append(text, at, e.offset - at);
    if (e.length == 0 && e.text == primary->function)
      declAt = static_cast<unsigned>(after.size()) + primary->nameInFunction;
    else if (e.length > 0)
      callAt = static_cast<unsigned>(after.size()) + primary->nameInCall;
    after += e.text;
    at = e.offset + e.length;
  }
  after.append(text, at, std::string::npos);
  std::vector<Overlay> afterOverlays = overlays;
  auto own = std::find_if(afterOverlays.begin(), afterOverlays.end(),
                          [&](const Overlay &o) { return fileKey(o.path) == fileKey(file); });
  if (own != afterOverlays.end())
    own->text = after;
  else
    afterOverlays.push_back({file, after});

  json::Array notes;
  std::set<std::string> reported;
  bool clash = false;
  for (size_t i = 0; i < tasks.size() && !cancelled; ++i) {
    if (!analyses[i].parsed)
      continue;
    Check c;
    std::vector<Error> errors = run(tasks[i], file, afterOverlays,
                                    [&] { return std::make_unique<FunctionChecker>(c, name, declAt, callAt); });
    if (!clash && !c.clashes.empty() && errors.size() <= analyses[i].errors.size()) {
      clash = true;
      notes.push_back(note("clash", "blocker",
                           "'" + name + "' cannot be used here: " + c.clashes.front() + ". Choose another name.", file));
    }
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[f, line, msg] : analyses[i].errors)
      old.insert({f, msg});
    for (const auto &[f, line, msg] : errors) {
      auto found = old.find({f, msg});
      if (found != old.end()) {
        old.erase(found);
        continue;
      }
      std::string where = llvm::sys::path::filename(f).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(where).second)
        notes.push_back(note("newError", "warning", "After extracting: " + where, file));
    }
  }
  if (cancelled)
    return fail("cancelled");
  if (!reported.empty())
    notes.push_back(note("compile", "blocker", "The extracted code does not compile (" + *reported.begin() + ").",
                         file));
  for (const auto &[code, message] : warnings)
    notes.push_back(note(code, "warning", message, file));

  json::Array editList;
  for (const Edit &e : edits)
    editList.push_back(json::Object{{"path", file},
                                    {"offset", static_cast<int64_t>(e.offset)},
                                    {"length", static_cast<int64_t>(e.length)},
                                    {"newText", e.text},
                                    {"kind", "code"},
                                    {"selected", true}});
  json::Array parses;
  for (size_t i = 0; i < tasks.size(); ++i)
    parses.push_back(json::Object{{"config", tasks[i].config},
                                  {"file", file},
                                  {"ok", analyses[i].parsed},
                                  {"errors", static_cast<int64_t>(analyses[i].errors.size())}});
  return json::Object{
      {"symbol", json::Object{{"name", name}, {"newName", name}, {"kind", "function"}, {"declarations", json::Array{file}}}},
      {"edits", std::move(editList)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
  };
}

} // namespace opcode
