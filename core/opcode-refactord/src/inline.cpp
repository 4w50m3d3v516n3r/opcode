#include "inline.h"

#include "ast.h"
#include "rename.h"

#include <clang/AST/ExprCXX.h>
#include <clang/AST/ParentMapContext.h>
#include <clang/AST/StmtCXX.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;

namespace {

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

/// The declaration a name refers to, as a position in the text before the
/// refactoring: main-file offsets, or "file:offset" elsewhere.
std::string declKey(const clang::SourceManager &sm, const clang::Decl *d) {
  auto loc = sm.getDecomposedLoc(sm.getFileLoc(d->getLocation()));
  if (loc.first == sm.getMainFileID())
    return std::to_string(loc.second);
  auto entry = sm.getFileEntryRefForID(loc.first);
  return (entry ? fileKey(entry->getName()) : std::string("?")) + ":" + std::to_string(loc.second);
}

struct Use {
  unsigned offset;
  bool parens;
};

/// What one configuration says about the variable at the cursor.
struct InlineAnalysis {
  bool parsed = false;
  bool found = false;
  bool typeAlias = false; // the cursor is on a type alias: planInlineType
  std::string refuse;
  std::string name;
  unsigned initBegin = 0, initEnd = 0;
  std::vector<Use> uses;
  bool deleteDeclaration = true;
  unsigned deleteBegin = 0, deleteEnd = 0;
  std::map<unsigned, std::string> initRefs; // offset in the initializer → declaration
  std::set<unsigned> stray;                 // the name where the AST has none
  std::vector<Error> errors;
};

class InlineAnalyzer : public clang::ASTConsumer {
public:
  InlineAnalyzer(InlineAnalysis &a, unsigned cursor, bool all, const std::string &text)
      : a_(a), cursor_(cursor), all_(all), text_(text) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    a_.parsed = true;
    const clang::SourceManager &sm = ctx.getSourceManager();
    auto offset = [&](clang::SourceLocation loc) -> std::optional<unsigned> {
      if (loc.isMacroID())
        return std::nullopt;
      auto d = sm.getDecomposedLoc(loc);
      if (d.first != sm.getMainFileID())
        return std::nullopt;
      return d.second;
    };
    // The variable at the cursor, and every reference to it.
    struct Find : MainFileVisitor<Find> {
      using MainFileVisitor::MainFileVisitor;
      bool covers(clang::SourceLocation loc, const clang::NamedDecl *d) {
        auto at = (*offset)(loc);
        return at && *at <= cursor && cursor <= *at + d->getName().size();
      }
      void know(clang::SourceLocation loc) {
        if (auto at = (*offset)(loc))
          known.insert(*at);
      }
      bool VisitNamedDecl(clang::NamedDecl *d) {
        know(d->getLocation());
        return true;
      }
      bool VisitMemberExpr(clang::MemberExpr *m) {
        know(m->getMemberLoc());
        return true;
      }
      bool VisitVarDecl(clang::VarDecl *v) {
        if (!var && v->getIdentifier() && covers(v->getLocation(), v))
          var = v;
        return true;
      }
      bool VisitTypedefNameDecl(clang::TypedefNameDecl *t) {
        if (!var && covers(t->getLocation(), t))
          alias = true;
        return true;
      }
      bool VisitTypedefTypeLoc(clang::TypedefTypeLoc tl) {
        know(tl.getNameLoc());
        if (!var && covers(tl.getNameLoc(), tl.getDecl()))
          alias = true;
        return true;
      }
      bool VisitTemplateSpecializationTypeLoc(clang::TemplateSpecializationTypeLoc tl) {
        const auto *t = llvm::dyn_cast_or_null<clang::TypeAliasTemplateDecl>(
            tl.getTypePtr()->getTemplateName().getAsTemplateDecl());
        if (t && !var && covers(tl.getTemplateNameLoc(), t))
          alias = true;
        return true;
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        know(r->getLocation());
        refs.push_back(r);
        if (!var && covers(r->getLocation(), r->getDecl())) {
          other = r->getDecl();
          if (auto *v = llvm::dyn_cast<clang::VarDecl>(r->getDecl())) {
            var = v;
            at = r;
          }
        }
        return true;
      }
      std::function<std::optional<unsigned>(clang::SourceLocation)> *offset = nullptr;
      unsigned cursor = 0;
      const clang::VarDecl *var = nullptr;
      const clang::NamedDecl *other = nullptr;
      const clang::DeclRefExpr *at = nullptr;
      bool alias = false; // a type alias at the cursor
      std::vector<const clang::DeclRefExpr *> refs;
      std::set<unsigned> known; // where the AST has a name
    } find(ctx);
    std::function<std::optional<unsigned>(clang::SourceLocation)> off = offset;
    find.offset = &off;
    find.cursor = cursor_;
    find.TraverseAST(ctx);
    if (find.alias && !find.var) {
      a_.typeAlias = true;
      return;
    }
    if (!find.var) {
      if (find.other)
        a_.refuse = "Inlining " + std::string(llvm::isa<clang::FunctionDecl>(find.other) ? "functions" : "this kind of symbol") +
                    " is not supported yet.";
      return;
    }
    a_.found = true;
    const clang::VarDecl *v = find.var;
    a_.name = v->getNameAsString();
    if (llvm::isa<clang::ParmVarDecl>(v) || !v->hasLocalStorage()) {
      a_.refuse = "'" + a_.name + "' is not a local variable; only local variables can be inlined yet.";
      return;
    }

    // The declaration.
    auto parents = ctx.getParents(*v);
    const clang::DeclStmt *ds = parents.empty() ? nullptr : parents[0].get<clang::DeclStmt>();
    const clang::CompoundStmt *block = nullptr;
    if (ds) {
      auto blockParents = ctx.getParents(*ds);
      if (!blockParents.empty())
        block = blockParents[0].get<clang::CompoundStmt>();
    }
    if (!ds || !block) {
      a_.refuse = "'" + a_.name + "' is declared in a condition or a for statement.";
      return;
    }
    if (!ds->isSingleDecl()) {
      a_.refuse = "'" + a_.name + "' is declared together with other variables.";
      return;
    }
    const clang::Expr *init = v->getInit();
    if (!init || v->getInitStyle() != clang::VarDecl::CInit) {
      a_.refuse = "'" + a_.name + "' is not initialized with '='.";
      return;
    }
    auto initRange = rangeOf(init, sm, ctx.getLangOpts());
    auto declRange = rangeOf(ds, sm, ctx.getLangOpts());
    if (!initRange || !declRange || v->getLocation().isMacroID()) {
      a_.refuse = "'" + a_.name + "' is declared by a macro.";
      return;
    }
    // The initializer as written: without implicit conversions (also a
    // converting or copying constructor), whose type it has at a use.
    const clang::Expr *written = init;
    for (;;) {
      written = written->IgnoreImplicit();
      const auto *ce = llvm::dyn_cast<clang::CXXConstructExpr>(written);
      if (ce && !llvm::isa<clang::CXXTemporaryObjectExpr>(ce) && ce->getNumArgs() == 1 && !ce->isListInitialization())
        written = ce->getArg(0);
      else
        break;
    }
    clang::QualType vt = v->getType();
    if (!vt->isReferenceType() && !vt->isDependentType() && !written->isTypeDependent()) {
      clang::QualType wt = written->getType();
      if (wt->isArrayType() || wt->isFunctionType())
        wt = ctx.getDecayedType(wt);
      if (ctx.getCanonicalType(vt.getUnqualifiedType()) != ctx.getCanonicalType(wt.getUnqualifiedType())) {
        a_.refuse = "'" + a_.name + "' has type " + vt.getAsString() + " but its initializer " +
                    wt.getAsString() + "; inlining would change the type where it is used.";
        return;
      }
    }
    a_.initBegin = initRange->first;
    a_.initEnd = initRange->second;
    int prec = precedence(init);

    // The uses.
    std::vector<const clang::DeclRefExpr *> uses;
    for (const clang::DeclRefExpr *r : find.refs)
      if (r->getDecl() == v)
        uses.push_back(r);
    for (const clang::DeclRefExpr *r : uses) {
      auto at = offset(r->getLocation());
      if (!at) {
        a_.refuse = "'" + a_.name + "' is used in a macro.";
        return;
      }
      if (!vt->isReferenceType() && mayWrite(ctx, r)) {
        a_.refuse = "'" + a_.name + "' is changed (or its address taken) at line " + std::to_string(lineOf(text_, *at)) +
                    "; only variables that are not changed after their declaration can be inlined.";
        return;
      }
    }
    if (find.at && !all_) {
      uses = {find.at};
      a_.deleteDeclaration = false;
    }

    // The name where this configuration has no name (an inactive branch,
    // a macro body): planInline refuses those no configuration compiles.
    if (a_.deleteDeclaration) {
      const clang::Stmt *body = block;
      for (clang::DynTypedNode n = clang::DynTypedNode::create(*block);;) {
        auto ps = ctx.getParents(n);
        if (ps.empty())
          break;
        n = ps[0];
        if (const auto *f = n.get<clang::FunctionDecl>()) {
          body = f->getBody();
          break;
        }
        if (const auto *l = n.get<clang::LambdaExpr>()) {
          body = l->getBody();
          break;
        }
      }
      if (auto r = rangeOf(body, sm, ctx.getLangOpts())) {
        // The lexer stops only at a NUL at the buffer's end: lex to the end
        // of the (NUL-terminated) text and stop after the body.
        const char *begin = text_.data();
        clang::Lexer lex(clang::SourceLocation(), ctx.getLangOpts(), begin, begin + r->first, begin + text_.size());
        clang::Token tok;
        for (;;) {
          lex.LexFromRawLexer(tok);
          unsigned at = static_cast<unsigned>(lex.getBufferLocation() - begin) - tok.getLength();
          if (tok.is(clang::tok::eof) || at >= r->second)
            break;
          if (tok.is(clang::tok::raw_identifier) && tok.getRawIdentifier() == a_.name && !find.known.count(at))
            a_.stray.insert(at);
        }
      }
    }

    // When the initializer gives the same value at every use.
    bool pure = !init->HasSideEffects(ctx, /*IncludePossibleEffects=*/true);
    if (uses.empty() && !pure) {
      a_.refuse = "'" + a_.name + "' is not used, but its initializer has side effects.";
      return;
    }
    if (!a_.deleteDeclaration && !pure) {
      a_.refuse = "The initializer has side effects; inlining one use would run them twice.";
      return;
    }
    // A reference always refers to the object its initializer names: a
    // variable, or a member of one.
    auto designates = [](const clang::Expr *e) {
      for (;;) {
        e = e->IgnoreParenImpCasts();
        if (const auto *m = llvm::dyn_cast<clang::MemberExpr>(e)) {
          if (m->isArrow())
            return false;
          e = m->getBase();
          continue;
        }
        const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(e);
        return r && llvm::isa<clang::VarDecl>(r->getDecl());
      }
    };
    bool same = vt->isReferenceType() && init->isGLValue() ? designates(init) : pure && stable(ctx, init, block);
    if (!uses.empty() && !same) {
      // The single use must be evaluated exactly once in the next statement,
      // with nothing sequenced before it.
      std::string why = uses.size() > 1
                            ? "its initializer has side effects or reads something that may change, and it is used " +
                                  std::to_string(uses.size()) + " times"
                            : "";
      const clang::Stmt *next = nullptr;
      for (auto it = block->body_begin(); it != block->body_end(); ++it)
        if (*it == ds && it + 1 != block->body_end())
          next = *(it + 1);
      std::vector<const void *> chain;
      if (why.empty()) {
        clang::DynTypedNode n = clang::DynTypedNode::create(*uses.front());
        const clang::Stmt *cur = uses.front();
        for (;;) {
          chain.push_back(n.getMemoizationData());
          auto ps = ctx.getParents(n);
          if (ps.empty() || ps[0].get<clang::CompoundStmt>()) {
            if (!ps.empty() && ps[0].get<clang::CompoundStmt>() == block && cur == next)
              break;
            why = "its initializer has side effects or reads something that may change, and the use is not in the "
                  "next statement";
            break;
          }
          const clang::DynTypedNode &p = ps[0];
          if (const auto *s = p.get<clang::Stmt>()) {
            if (std::string c = context(s, cur); !c.empty()) {
              why = "its initializer has side effects, and the use " + c.substr(c.find(' ') + 1);
              break;
            }
            cur = s;
          } else {
            cur = nullptr;
          }
          n = p;
        }
      }
      if (why.empty() && next) {
        Collector all;
        all.TraverseStmt(const_cast<clang::Stmt *>(next));
        for (const clang::Expr *x : all.exprs) {
          bool effect = llvm::isa<clang::CallExpr, clang::CXXNewExpr, clang::CXXDeleteExpr, clang::CXXThrowExpr>(x);
          if (const auto *b = llvm::dyn_cast<clang::BinaryOperator>(x))
            effect = b->isAssignmentOp();
          if (const auto *u = llvm::dyn_cast<clang::UnaryOperator>(x))
            effect = u->isIncrementDecrementOp();
          if (effect && x->HasSideEffects(ctx) && sequencedBefore(ctx, x, chain)) {
            why = "something in the next statement runs before the use and may change the value";
            break;
          }
        }
      }
      if (!why.empty()) {
        a_.refuse = "'" + a_.name + "' cannot be inlined: " + why + ".";
        return;
      }
    }

    for (const clang::DeclRefExpr *r : uses)
      a_.uses.push_back({*offset(r->getLocation()), needParens(ctx, r, prec)});

    // The names the initializer uses.
    Collector names;
    names.TraverseStmt(const_cast<clang::Expr *>(init));
    for (const clang::Expr *x : names.exprs)
      if (const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(x))
        if (auto at = offset(r->getLocation()); at && *at >= a_.initBegin && *at < a_.initEnd)
          a_.initRefs[*at - a_.initBegin] = declKey(sm, r->getDecl());

    // The declaration's text: whole lines when it is alone on its line.
    unsigned b = declRange->first, e = declRange->second;
    unsigned lineStart = lineStartOf(text_, b);
    unsigned after = e;
    while (after < text_.size() && (text_[after] == ' ' || text_[after] == '\t'))
      ++after;
    bool alone = llvm::StringRef(text_).slice(lineStart, b).trim().empty() &&
                 (after >= text_.size() || text_[after] == '\n' || text_[after] == '\r');
    if (alone) {
      if (after < text_.size() && text_[after] == '\r')
        ++after;
      if (after < text_.size() && text_[after] == '\n')
        ++after;
      a_.deleteBegin = lineStart;
      a_.deleteEnd = after;
    } else {
      a_.deleteBegin = b;
      a_.deleteEnd = after;
    }
  }

private:
  InlineAnalysis &a_;
  unsigned cursor_;
  bool all_;
  const std::string &text_;
};

struct Copy {
  unsigned begin, length; // in the text after
};

/// After inlining: every name in an inlined copy refers to what it referred
/// to in the initializer.
class InlineChecker : public clang::ASTConsumer {
public:
  InlineChecker(Check &c, std::vector<Copy> copies, const std::map<unsigned, std::string> &expected,
                std::function<std::optional<unsigned>(unsigned)> toBefore)
      : c_(c), copies_(std::move(copies)), expected_(expected), toBefore_(std::move(toBefore)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    c_.parsed = true;
    const clang::SourceManager &sm = ctx.getSourceManager();
    struct Refs : MainFileVisitor<Refs> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        all.push_back(r);
        return true;
      }
      std::vector<const clang::DeclRefExpr *> all;
    } refs(ctx);
    refs.TraverseAST(ctx);
    for (const clang::DeclRefExpr *r : refs.all) {
      if (r->getLocation().isMacroID())
        continue;
      auto at = sm.getDecomposedLoc(r->getLocation());
      if (at.first != sm.getMainFileID())
        continue;
      for (const Copy &c : copies_) {
        if (at.second < c.begin || at.second >= c.begin + c.length)
          continue;
        auto want = expected_.find(at.second - c.begin);
        std::string got = declKey(sm, r->getDecl());
        if (got.find(':') == std::string::npos) {
          auto before = toBefore_(static_cast<unsigned>(std::stoul(got)));
          got = before ? std::to_string(*before) : "new";
        }
        if (want == expected_.end() || want->second != got)
          c_.clashes.push_back("'" + r->getDecl()->getNameAsString() +
                               "' in the inlined initializer would refer to another declaration there");
      }
    }
  }

private:
  Check &c_;
  std::vector<Copy> copies_;
  const std::map<unsigned, std::string> &expected_;
  std::function<std::optional<unsigned>(unsigned)> toBefore_;
};

} // namespace

llvm::Expected<json::Value> planInline(Engine &engine, const json::Object &params,
                                       const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  bool all = params.getBoolean("all").value_or(true);
  if (file.empty() || !offset)
    return fail("inline/plan needs file and offset");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::string text = fileText(overlays, file);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto planned = tasksFor(engine, params, fallback);
  if (!planned)
    return planned.takeError();
  std::vector<Task> tasks = std::move(*planned);

  std::vector<InlineAnalysis> analyses(tasks.size());
  unsigned cursor = static_cast<unsigned>(std::max<int64_t>(0, *offset));
  for (size_t i = 0; i < tasks.size() && !cancelled; ++i) {
    InlineAnalysis &a = analyses[i];
    a.errors =
        run(tasks[i], file, overlays, [&] { return std::make_unique<InlineAnalyzer>(a, cursor, all, text); });
  }
  if (cancelled)
    return fail("cancelled");
  if (std::any_of(analyses.begin(), analyses.end(), [](const InlineAnalysis &a) { return a.typeAlias; }))
    return planInlineType(engine, params, cancelled);
  const InlineAnalysis *primary = nullptr;
  for (const auto &a : analyses) {
    if (!a.refuse.empty())
      return fail("Cannot inline: " + a.refuse);
    if (a.found && !primary)
      primary = &a;
  }
  if (primary && primary->deleteDeclaration) {
    // The name in code no configuration compiles would be left behind.
    std::optional<std::set<unsigned>> stray;
    for (const auto &a : analyses) {
      if (!a.found)
        continue;
      if (!stray) {
        stray = a.stray;
        continue;
      }
      std::set<unsigned> both;
      std::set_intersection(stray->begin(), stray->end(), a.stray.begin(), a.stray.end(),
                            std::inserter(both, both.begin()));
      stray = std::move(both);
    }
    if (stray && !stray->empty())
      return fail("Cannot inline: '" + primary->name + "' appears at line " +
                  std::to_string(lineOf(text, *stray->begin())) +
                  " in code no configuration compiles (an inactive #if branch) or in a macro.");
  }
  if (!primary) {
    bool parsed = std::any_of(analyses.begin(), analyses.end(), [](const InlineAnalysis &a) { return a.parsed; });
    return fail(parsed ? "Place the cursor on a local variable to inline it." : "the file could not be parsed");
  }

  // The edits: every use (from any configuration), and the declaration.
  std::string initializer = text.substr(primary->initBegin, primary->initEnd - primary->initBegin);
  std::map<unsigned, bool> uses; // offset → parens
  for (const auto &a : analyses)
    for (const Use &u : a.uses)
      uses[u.offset] = uses[u.offset] || u.parens;
  struct Edit {
    unsigned offset, length;
    std::string text;
  };
  std::vector<Edit> edits;
  for (const auto &[at, parens] : uses)
    edits.push_back({at, static_cast<unsigned>(primary->name.size()),
                     parens ? "(" + initializer + ")" : initializer});
  if (primary->deleteDeclaration)
    edits.push_back({primary->deleteBegin, primary->deleteEnd - primary->deleteBegin, ""});
  std::sort(edits.begin(), edits.end(), [](const Edit &a, const Edit &b) { return a.offset < b.offset; });

  std::string after;
  std::vector<Copy> copies;
  struct Shift {
    unsigned afterBegin, afterEnd, before, beforeEnd;
  };
  std::vector<Shift> shifts;
  unsigned at = 0;
  for (const Edit &e : edits) {
    after.append(text, at, e.offset - at);
    unsigned start = static_cast<unsigned>(after.size());
    unsigned inner = e.text.size() > initializer.size() ? 1 : 0; // after "("
    if (!e.text.empty())
      copies.push_back({start + inner, static_cast<unsigned>(initializer.size())});
    after += e.text;
    shifts.push_back({start, static_cast<unsigned>(after.size()), e.offset, e.offset + e.length});
    at = e.offset + e.length;
  }
  after.append(text, at, std::string::npos);
  auto toBefore = [shifts](unsigned a) -> std::optional<unsigned> {
    long delta = 0;
    for (const Shift &s : shifts) {
      if (a < s.afterBegin)
        break;
      if (a < s.afterEnd)
        return std::nullopt; // inside an edit
      delta = static_cast<long>(s.beforeEnd) - static_cast<long>(s.afterEnd);
    }
    return static_cast<unsigned>(static_cast<long>(a) + delta);
  };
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
    std::vector<Error> errors = run(tasks[i], file, afterOverlays, [&] {
      return std::make_unique<InlineChecker>(c, copies, primary->initRefs, toBefore);
    });
    if (!clash && !c.clashes.empty()) {
      clash = true;
      notes.push_back(note("clash", "blocker", "Cannot inline here: " + c.clashes.front() + ".", file));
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
        notes.push_back(note("newError", "warning", "After inlining: " + where, file));
    }
  }
  if (cancelled)
    return fail("cancelled");
  if (!reported.empty())
    notes.push_back(
        note("compile", "blocker", "The inlined code does not compile (" + *reported.begin() + ").", file));

  json::Array editList;
  for (const Edit &e : edits)
    editList.push_back(json::Object{{"path", file},
                                    {"offset", static_cast<int64_t>(e.offset)},
                                    {"length", static_cast<int64_t>(e.length)},
                                    {"newText", e.text},
                                    {"kind", "code"},
                                    {"selected", true}});
  json::Array parsesList;
  for (size_t i = 0; i < tasks.size(); ++i)
    parsesList.push_back(json::Object{{"config", tasks[i].config},
                                      {"file", file},
                                      {"ok", analyses[i].parsed},
                                      {"errors", static_cast<int64_t>(analyses[i].errors.size())}});
  return json::Object{
      {"symbol", json::Object{{"name", primary->name},
                              {"newName", ""},
                              {"kind", "variable"},
                              {"declarations", json::Array{file}}}},
      {"edits", std::move(editList)},
      {"notes", std::move(notes)},
      {"parses", std::move(parsesList)},
  };
}

} // namespace opcode
