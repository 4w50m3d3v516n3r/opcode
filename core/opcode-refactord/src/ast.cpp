#include "ast.h"

#include <clang/AST/ExprCXX.h>
#include <clang/AST/ParentMapContext.h>
#include <clang/AST/StmtCXX.h>
#include <clang/Index/USRGeneration.h>
#include <llvm/Support/MemoryBuffer.h>

#include <algorithm>
#include <cctype>
#include <set>
#include <thread>

namespace opcode::ast {

namespace json = llvm::json;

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

/// Why the expression under `parent` (reached through `child`) is not
/// evaluated exactly once per run of its statement ("" when it is).
std::string context(const clang::Stmt *parent, const clang::Stmt *child) {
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
bool sequencedBefore(clang::ASTContext &ctx, const clang::Expr *x, const std::vector<const void *> &chain) {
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
bool evaluatedIn(clang::ASTContext &ctx, const clang::Expr *x, const clang::CompoundStmt *block) {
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
bool stable(clang::ASTContext &ctx, const clang::Expr *e, const clang::CompoundStmt *block) {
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

/// Whether the variable named by `e` may be changed (or escape) there.
bool mayWrite(clang::ASTContext &ctx, const clang::Expr *e) {
  const clang::Expr *cur = e;
  for (;;) {
    auto ps = ctx.getParents(*cur);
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
    if (const auto *c = p.get<clang::AbstractConditionalOperator>()) {
      // A branch is the result: as the result is used.
      if (c->getCond() == cur || !c->isGLValue())
        return false;
      cur = c;
      continue;
    }
    if (const auto *b = p.get<clang::BinaryOperator>()) {
      if (b->getOpcode() == clang::BO_Comma) {
        if (b->getLHS() == cur || !b->isGLValue())
          return false; // discarded
        cur = b;
        continue;
      }
      return b->isAssignmentOp() && b->getLHS() == cur;
    }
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
        for (const auto &dsNode : ctx.getParents(*vd))
          if (const auto *ds = dsNode.get<clang::DeclStmt>())
            for (const auto &forNode : ctx.getParents(*ds))
              if (const auto *fr = forNode.get<clang::CXXForRangeStmt>(); fr && fr->getRangeStmt() == ds)
                return byRef(fr->getLoopVariable()->getType());
      return byRef(vd->getType());
    }
    return true;
  }
}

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
                  const std::string &path) {
  json::Object n{{"code", code}, {"severity", severity}, {"message", message}};
  if (!path.empty())
    n["path"] = path;
  return n;
}


/// How tightly an expression as written binds (higher is tighter; 16 is a
/// primary or postfix expression, 17 a parenthesized one).
int precedence(const clang::Expr *e) {
  e = e->IgnoreImplicit();
  auto binary = [](clang::BinaryOperatorKind k) {
    switch (k) {
    case clang::BO_PtrMemD:
    case clang::BO_PtrMemI:
      return 15;
    case clang::BO_Mul:
    case clang::BO_Div:
    case clang::BO_Rem:
      return 14;
    case clang::BO_Add:
    case clang::BO_Sub:
      return 13;
    case clang::BO_Shl:
    case clang::BO_Shr:
      return 12;
    case clang::BO_Cmp:
      return 11;
    case clang::BO_LT:
    case clang::BO_GT:
    case clang::BO_LE:
    case clang::BO_GE:
      return 10;
    case clang::BO_EQ:
    case clang::BO_NE:
      return 9;
    case clang::BO_And:
      return 8;
    case clang::BO_Xor:
      return 7;
    case clang::BO_Or:
      return 6;
    case clang::BO_LAnd:
      return 5;
    case clang::BO_LOr:
      return 4;
    case clang::BO_Comma:
      return 1;
    default:
      return 2; // assignments
    }
  };
  if (llvm::isa<clang::ParenExpr>(e))
    return 17;
  if (const auto *b = llvm::dyn_cast<clang::BinaryOperator>(e))
    return binary(b->getOpcode());
  if (llvm::isa<clang::AbstractConditionalOperator>(e))
    return 3;
  if (llvm::isa<clang::CXXThrowExpr>(e))
    return 2;
  if (const auto *o = llvm::dyn_cast<clang::CXXOperatorCallExpr>(e)) {
    if (o->isInfixBinaryOp())
      return binary(clang::BinaryOperator::getOverloadedOpcode(o->getOperator()));
    auto k = o->getOperator();
    if (k == clang::OO_Call || k == clang::OO_Subscript || k == clang::OO_Arrow || o->getNumArgs() == 2)
      return 16; // a call, subscript, -> or postfix ++/--
    return 15;
  }
  if (const auto *u = llvm::dyn_cast<clang::UnaryOperator>(e))
    return u->isPostfix() ? 16 : 15;
  if (llvm::isa<clang::CStyleCastExpr, clang::UnaryExprOrTypeTraitExpr, clang::CXXNewExpr, clang::CXXDeleteExpr,
                clang::CoawaitExpr>(e))
    return 15;
  return 16;
}

/// Whether an expression of precedence `p` needs parentheses in place of
/// the use `use`.
bool needParens(clang::ASTContext &ctx, const clang::Expr *use, int p) {
  if (p >= 16)
    return false;
  const clang::Stmt *child = use;
  for (;;) {
    auto ps = ctx.getParents(*child);
    if (ps.empty())
      return true;
    const clang::DynTypedNode &n = ps[0];
    if (const auto *ic = n.get<clang::ImplicitCastExpr>()) {
      child = ic;
      continue;
    }
    if (n.get<clang::ParenExpr>())
      return false;
    auto infix = [&](int q, bool rightAssoc, const clang::Stmt *lhs, const clang::Stmt *rhs) {
      if (p != q)
        return p < q;
      return rightAssoc ? child == lhs : child == rhs;
    };
    if (const auto *b = n.get<clang::BinaryOperator>())
      return infix(precedence(b), b->isAssignmentOp(), b->getLHS(), b->getRHS());
    if (const auto *o = n.get<clang::CXXOperatorCallExpr>()) {
      if (o->isInfixBinaryOp())
        return infix(precedence(o), o->isAssignmentOp(), o->getArg(0), o->getArg(1));
      if (o->getOperator() == clang::OO_Call || o->getOperator() == clang::OO_Subscript)
        return o->getArg(0) == child ? true : p < 2;
      return true; // unary or ->
    }
    if (const auto *c = n.get<clang::AbstractConditionalOperator>())
      return child == c->getCond() ? p < 4 : p < 3;
    if (const auto *u = n.get<clang::UnaryOperator>())
      return u->isPostfix() || p < 15;
    if (n.get<clang::CStyleCastExpr>() || n.get<clang::UnaryExprOrTypeTraitExpr>())
      return p < 15;
    if (n.get<clang::MemberExpr>())
      return true;
    if (const auto *a = n.get<clang::ArraySubscriptExpr>())
      return child == a->getIdx() ? false : true;
    if (const auto *call = n.get<clang::CallExpr>())
      return call->getCallee() == child ? true : p < 2;
    if (n.get<clang::CXXConstructExpr>() || n.get<clang::InitListExpr>() || n.get<clang::ParenListExpr>() ||
        n.get<clang::VarDecl>() || n.get<clang::ReturnStmt>() || n.get<clang::IfStmt>() ||
        n.get<clang::WhileStmt>() || n.get<clang::DoStmt>() || n.get<clang::ForStmt>() ||
        n.get<clang::SwitchStmt>() || n.get<clang::CompoundStmt>())
      return p < 2;
    return true;
  }
}

unsigned lineOf(const std::string &text, unsigned offset) {
  return 1 + static_cast<unsigned>(std::count(text.begin(), text.begin() + std::min<size_t>(offset, text.size()), '\n'));
}

std::string declUsr(const clang::Decl *d) {
  llvm::SmallString<128> buf;
  if (!d || clang::index::generateUSRForDecl(d, buf))
    return {};
  return buf.str().str();
}

void parallel(size_t n, const std::function<void(size_t)> &fn, const std::atomic<bool> &cancelled) {
  std::atomic<size_t> next{0};
  unsigned threads = std::max(1u, std::thread::hardware_concurrency() / 2);
  threads = static_cast<unsigned>(std::min<size_t>(threads, n));
  std::vector<std::thread> pool;
  for (unsigned i = 0; i < threads; ++i)
    pool.emplace_back([&] {
      for (size_t k; !cancelled && (k = next++) < n;)
        fn(k);
    });
  for (auto &t : pool)
    t.join();
}

} // namespace opcode::ast
