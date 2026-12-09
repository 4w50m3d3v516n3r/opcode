// Inline function (R1): every call of a function becomes its body.
#include "inline.h"

#include "ast.h"

#include <clang/AST/ExprCXX.h>
#include <clang/AST/ParentMapContext.h>
#include <clang/AST/StmtCXX.h>
#include <clang/Index/USRGeneration.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;

namespace {

std::string usrOf(const clang::Decl *d) {
  llvm::SmallString<128> buf;
  if (clang::index::generateUSRForDecl(d, buf))
    return {};
  return buf.str().str();
}

/// A place in a file: its key and the [begin, end) of a node there.
struct Span {
  std::string file;
  unsigned begin = 0, end = 0;
};

/// Where a node is written (not in a macro), in any file of the unit.
template <typename Node> std::optional<Span> spanOf(const Node *n, const clang::ASTContext &ctx) {
  const clang::SourceManager &sm = ctx.getSourceManager();
  clang::SourceRange r = n->getSourceRange();
  if (r.isInvalid() || r.getBegin().isMacroID() || r.getEnd().isMacroID())
    return std::nullopt;
  clang::SourceLocation end = clang::Lexer::getLocForEndOfToken(r.getEnd(), 0, sm, ctx.getLangOpts());
  auto b = sm.getDecomposedLoc(r.getBegin());
  auto e = sm.getDecomposedLoc(end);
  if (b.first != e.first || e.second < b.second)
    return std::nullopt;
  auto entry = sm.getFileEntryRefForID(b.first);
  if (!entry)
    return std::nullopt;
  llvm::SmallString<256> path(entry->getName());
  sm.getFileManager().makeAbsolutePath(path);
  return Span{fileKey(path), b.second, e.second};
}

/// How a name in inlined text is checked: a function-local variable by its
/// declaration's offset in the main file ("@123"), anything else by USR.
std::string nameKey(const clang::ASTContext &ctx, const clang::ValueDecl *d,
                    const std::function<std::optional<unsigned>(unsigned)> &toBefore = {}) {
  const auto *v = llvm::dyn_cast<clang::VarDecl>(d);
  if (v && v->isLocalVarDeclOrParm()) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    auto at = sm.getDecomposedLoc(sm.getFileLoc(v->getLocation()));
    if (at.first != sm.getMainFileID())
      return "local";
    if (!toBefore)
      return "@" + std::to_string(at.second);
    auto before = toBefore(at.second);
    return before ? "@" + std::to_string(*before) : "new";
  }
  return usrOf(d);
}

/// The smallest precedence an expression needs to stand at `use` without
/// parentheses.
int minPrecedence(clang::ASTContext &ctx, const clang::Expr *use) {
  for (int p = 0; p < 17; ++p)
    if (!needParens(ctx, use, p))
      return p;
  return 17;
}

/// The written expression: without implicit conversions and constructors.
const clang::Expr *asWritten(const clang::Expr *e) {
  for (;;) {
    e = e->IgnoreImplicit();
    const auto *ce = llvm::dyn_cast<clang::CXXConstructExpr>(e);
    if (ce && !llvm::isa<clang::CXXTemporaryObjectExpr>(ce) && ce->getNumArgs() == 1 && !ce->isListInitialization())
      e = ce->getArg(0);
    else
      return e;
  }
}

bool sameType(clang::ASTContext &ctx, clang::QualType a, clang::QualType b) {
  if (a->isArrayType() || a->isFunctionType())
    a = ctx.getDecayedType(a);
  if (b->isArrayType() || b->isFunctionType())
    b = ctx.getDecayedType(b);
  return ctx.hasSameUnqualifiedType(a.getNonReferenceType(), b.getNonReferenceType());
}

/// Whether `e` always names the same object: a variable, or a `.` member of
/// one.
bool designates(const clang::Expr *e) {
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
}

/// The function's body, prepared for inlining.
struct Body {
  bool found = false;
  std::string refuse;
  bool statements = false; // a void function: its statements replace a call statement
  bool locals = false;     // the statements declare variables
  std::string text;        // the return expression, or the statements (indented as written)
  int precedence = 16;     // of the return expression
  bool sideEffects = false;
  struct Param {
    std::string name, declared; // declared: "T name" as a local
    bool reference = false, written = false, once = true;
    clang::QualType type;
    int uses = 0;
  };
  std::vector<Param> params;
  struct Use {
    unsigned offset;
    size_t param;
    int minPrec;
  };
  std::vector<Use> uses;                       // parameter uses, offsets in text
  std::map<unsigned, std::string> names;       // other names: offset in text → key
  std::vector<Span> declarations;              // every declaration of the function
};

/// A call to inline.
struct Call {
  Span span;              // the call, or (statements) the whole statement with its ';'
  std::string refuse;
  bool statement = false; // an expression statement in a block
  bool atCursor = false;
  int minPrec = 0;        // the precedence the place of the call needs
  std::string indent;     // of the statement's line
  struct Arg {
    std::string text;
    int precedence = 16;
    bool sideEffects = false, designates = false, sameType = true, glvalue = false;
    std::map<unsigned, std::string> names; // offset in text → key
  };
  std::vector<Arg> args;
};

struct FunctionAnalysis {
  bool parsed = false;
  std::string target; // the USR
  std::string name;
  Body body;
  std::vector<Call> calls;
  std::vector<Span> others;          // other references (its address taken, …)
  std::set<unsigned> stray;          // the name where the main file's AST has none
  std::string mainFile;
  std::vector<Error> errors;
};

class FunctionInliner : public clang::ASTConsumer {
public:
  FunctionInliner(FunctionAnalysis &a, std::optional<unsigned> cursor, const std::string &text)
      : a_(a), cursor_(cursor), text_(text) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    a_.parsed = true;
    const clang::SourceManager &sm = ctx.getSourceManager();
    // Every function declaration and reference in the unit.
    struct Visitor : clang::RecursiveASTVisitor<Visitor> {
      bool shouldVisitTemplateInstantiations() const { return false; }
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        if (usrOf(f) == target)
          decls.push_back(f);
        return true;
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(r->getDecl()); f && usrOf(f) == target)
          refs.push_back(r);
        return true;
      }
      std::string target;
      std::vector<const clang::FunctionDecl *> decls;
      std::vector<const clang::DeclRefExpr *> refs;
    } v;
    v.target = a_.target;
    v.TraverseAST(ctx);

    const clang::FunctionDecl *def = nullptr;
    for (const clang::FunctionDecl *f : v.decls) {
      if (auto s = spanOf(f, ctx))
        a_.body.declarations.push_back(*s);
      if (f->doesThisDeclarationHaveABody())
        def = f;
    }
    const clang::FunctionDecl *any = def ? def : v.decls.empty() ? nullptr : v.decls.front();
    if (any)
      a_.name = any->getNameAsString();
    if (def)
      analyzeBody(ctx, def);

    // The calls in the main file.
    std::set<unsigned> known;
    for (const clang::DeclRefExpr *r : v.refs) {
      if (r->getLocation().isMacroID() || !sm.isInMainFile(r->getLocation()))
        continue;
      unsigned at = sm.getFileOffset(r->getLocation());
      known.insert(at);
      const clang::CallExpr *call = callOf(ctx, r);
      if (!call) {
        if (auto s = spanOf(r, ctx))
          a_.others.push_back(*s);
        continue;
      }
      a_.calls.push_back(analyzeCall(ctx, call, r, at));
    }
    // The name where the main file's AST has none (an inactive branch, a
    // macro definition): the function is kept when it is there.
    for (const clang::FunctionDecl *f : v.decls)
      if (!f->getLocation().isMacroID() && sm.isInMainFile(f->getLocation()))
        known.insert(sm.getFileOffset(f->getLocation()));
    if (!a_.name.empty()) {
      const char *begin = text_.data();
      clang::Lexer lex(clang::SourceLocation(), ctx.getLangOpts(), begin, begin, begin + text_.size());
      clang::Token tok;
      for (;;) {
        lex.LexFromRawLexer(tok);
        if (tok.is(clang::tok::eof))
          break;
        unsigned at = static_cast<unsigned>(lex.getBufferLocation() - begin) - tok.getLength();
        if (tok.is(clang::tok::raw_identifier) && tok.getRawIdentifier() == a_.name && !known.count(at))
          a_.stray.insert(at);
      }
      // Names the AST explains in other ways (another declaration or a
      // member with the same name) are not stray.
      struct Names : clang::RecursiveASTVisitor<Names> {
        bool VisitNamedDecl(clang::NamedDecl *d) {
          add(d->getLocation());
          return true;
        }
        bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
          add(r->getLocation());
          return true;
        }
        bool VisitMemberExpr(clang::MemberExpr *m) {
          add(m->getMemberLoc());
          return true;
        }
        void add(clang::SourceLocation loc) {
          if (!loc.isMacroID() && sm->isInMainFile(loc))
            stray->erase(sm->getFileOffset(loc));
        }
        const clang::SourceManager *sm = nullptr;
        std::set<unsigned> *stray = nullptr;
      } names;
      names.sm = &sm;
      names.stray = &a_.stray;
      names.TraverseAST(ctx);
    }
  }

private:
  /// The call `r` is the callee of (directly, or through parentheses and
  /// the decay to a pointer).
  static const clang::CallExpr *callOf(clang::ASTContext &ctx, const clang::DeclRefExpr *r) {
    const clang::Expr *e = r;
    for (;;) {
      auto ps = ctx.getParents(*e);
      if (ps.empty())
        return nullptr;
      if (const auto *c = ps[0].get<clang::CallExpr>())
        return c->getCallee()->IgnoreParenImpCasts() == r && !llvm::isa<clang::CXXOperatorCallExpr>(c) ? c : nullptr;
      const auto *p = ps[0].get<clang::Expr>();
      if (!p || !(llvm::isa<clang::ImplicitCastExpr, clang::ParenExpr>(p)))
        return nullptr;
      e = p;
    }
  }

  void analyzeBody(clang::ASTContext &ctx, const clang::FunctionDecl *def) {
    Body &b = a_.body;
    b.found = true;
    std::string &why = b.refuse;
    const auto *body = llvm::dyn_cast_or_null<clang::CompoundStmt>(def->getBody());
    if (llvm::isa<clang::CXXMethodDecl>(def))
      why = "member functions cannot be inlined yet";
    else if (def->isTemplated() || def->getTemplatedKind() != clang::FunctionDecl::TK_NonTemplate)
      why = "templates cannot be inlined yet";
    else if (def->isVariadic())
      why = "it takes variable arguments";
    else if (def->isMain())
      why = "it is main";
    else if (!body || def->isDeleted() || def->isDefaulted())
      why = "it has no body to inline";
    else if (llvm::isa<clang::CoroutineBodyStmt>(def->getBody()))
      why = "it is a coroutine";
    if (!why.empty())
      return;
    for (const clang::ParmVarDecl *p : def->parameters())
      if (!p->getIdentifier())
        why = "a parameter has no name";
    if (!why.empty())
      return;

    // The form: one return statement, or a void function's statements.
    const clang::Expr *ret = nullptr;
    if (body->size() == 1)
      if (const auto *r = llvm::dyn_cast<clang::ReturnStmt>(body->body_front()))
        ret = r->getRetValue();
    std::optional<Span> textSpan;
    if (ret) {
      textSpan = spanOf(ret, ctx);
      b.precedence = precedence(ret);
      const clang::Expr *w = asWritten(ret);
      clang::QualType rt = def->getReturnType();
      if (!rt->isVoidType() && !rt->isReferenceType() && !sameType(ctx, rt, w->getType()))
        why = "it returns " + rt.getAsString() + " but its return expression is " + w->getType().getAsString() +
              "; the conversion would be lost at the calls";
      else if (!rt->isReferenceType() && rt->isRecordType() && w->isGLValue())
        why = "it returns a copy of an object; inlined, the call would name the object itself";
    } else if (def->getReturnType()->isVoidType()) {
      b.statements = true;
      Statements all;
      all.TraverseStmt(const_cast<clang::CompoundStmt *>(body));
      for (const clang::Stmt *s : all.all) {
        if (const auto *r = llvm::dyn_cast<clang::ReturnStmt>(s); r && !(s == body->body_back() && !r->getRetValue()))
          why = "it returns from the middle of its body";
        if (llvm::isa<clang::DeclStmt>(s))
          b.locals = true;
      }
      if (body->size() == 0) {
        why = "its body is empty";
      } else {
        const clang::Stmt *last = body->body_back();
        if (const auto *r = llvm::dyn_cast<clang::ReturnStmt>(last); r && body->size() == 1)
          why = "its body is empty";
        auto first = spanOf(body->body_front(), ctx);
        const clang::Stmt *end = last;
        if (llvm::isa<clang::ReturnStmt>(last) && body->size() > 1)
          end = *(body->body_end() - 2);
        auto lastSpan = spanOf(end, ctx);
        if (first && lastSpan && first->file == lastSpan->file) {
          // Statements end with ';' (or '}'), included.
          const clang::SourceManager &sm = ctx.getSourceManager();
          llvm::StringRef buffer = sm.getBufferData(sm.getFileID(sm.getFileLoc(body->getBeginLoc())));
          unsigned e = lastSpan->end;
          while (e < buffer.size() && (buffer[e] == ' ' || buffer[e] == '\t'))
            ++e;
          if (e < buffer.size() && buffer[e] == ';')
            ++e;
          textSpan = Span{first->file, first->begin, e};
        }
      }
    } else {
      why = "only functions whose body is one return statement, or void functions, can be inlined";
    }
    if (!why.empty())
      return;
    if (!textSpan) {
      why = "its body is written by a macro";
      return;
    }
    const clang::SourceManager &sm = ctx.getSourceManager();
    llvm::StringRef buffer = sm.getBufferData(sm.getFileID(sm.getFileLoc(body->getBeginLoc())));
    b.text = buffer.slice(textSpan->begin, textSpan->end).str();
    if (llvm::StringRef(b.text).contains("\n#") || llvm::StringRef(b.text).trim().starts_with("#"))
      why = "its body has preprocessor directives";

    // What the body does.
    Statements all;
    all.TraverseStmt(const_cast<clang::CompoundStmt *>(body));
    std::map<const clang::ParmVarDecl *, size_t> index;
    for (size_t i = 0; i < def->getNumParams(); ++i) {
      const clang::ParmVarDecl *p = def->getParamDecl(i);
      index[p] = i;
      Body::Param param;
      param.name = p->getNameAsString();
      param.type = p->getType();
      param.reference = p->getType()->isReferenceType();
      std::string declared;
      llvm::raw_string_ostream os(declared);
      p->getType().print(os, clang::PrintingPolicy(ctx.getLangOpts()), param.name);
      param.declared = declared;
      b.params.push_back(param);
    }
    for (const clang::Stmt *s : all.all) {
      if (llvm::isa<clang::GotoStmt, clang::IndirectGotoStmt, clang::LabelStmt>(s))
        why = "its body uses goto or labels";
      if (llvm::isa<clang::PredefinedExpr>(s))
        why = "its body uses __func__";
      if (llvm::isa<clang::CXXThisExpr>(s))
        why = "its body uses this";
      if (const auto *ds = llvm::dyn_cast<clang::DeclStmt>(s))
        for (const clang::Decl *d : ds->decls())
          if (const auto *v = llvm::dyn_cast<clang::VarDecl>(d); v && v->isStaticLocal())
            why = "its body has a static variable";
      if (const auto *e = llvm::dyn_cast<clang::Expr>(s);
          e && llvm::isa<clang::CallExpr, clang::BinaryOperator, clang::UnaryOperator, clang::CXXNewExpr,
                         clang::CXXDeleteExpr, clang::CXXThrowExpr>(e)) {
        bool effect = llvm::isa<clang::CallExpr, clang::CXXNewExpr, clang::CXXDeleteExpr, clang::CXXThrowExpr>(e);
        if (const auto *bo = llvm::dyn_cast<clang::BinaryOperator>(e))
          effect = bo->isAssignmentOp();
        if (const auto *u = llvm::dyn_cast<clang::UnaryOperator>(e))
          effect = u->isIncrementDecrementOp();
        if (effect && e->HasSideEffects(ctx))
          b.sideEffects = true;
      }
      const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(s);
      if (!r)
        continue;
      if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(r->getDecl()); f && usrOf(f) == a_.target)
        why = "it calls itself";
      auto at = spanOf(r, ctx);
      if (!at || at->file != textSpan->file || at->begin < textSpan->begin || at->begin >= textSpan->end) {
        if (!at)
          why = "its body uses a macro that names a parameter or another declaration";
        continue;
      }
      unsigned offset = at->begin - textSpan->begin;
      if (const auto *p = llvm::dyn_cast<clang::ParmVarDecl>(r->getDecl()); p && index.count(p)) {
        Body::Param &param = b.params[index[p]];
        ++param.uses;
        if (mayWrite(ctx, r))
          param.written = true;
        // Evaluated exactly once: no condition, loop or unevaluated operand
        // between the use and the body.
        const clang::Stmt *child = r;
        for (clang::DynTypedNode n = clang::DynTypedNode::create(*r);;) {
          auto ps = ctx.getParents(n);
          if (ps.empty())
            break;
          n = ps[0];
          const auto *parent = n.get<clang::Stmt>();
          if (!parent)
            continue; // a variable's declaration: its statement is next
          if (parent == body)
            break;
          if (!context(parent, child).empty() ||
              !llvm::isa<clang::Expr, clang::DeclStmt, clang::ReturnStmt>(parent))
            param.once = false;
          child = parent;
        }
        b.uses.push_back({offset, index[p], minPrecedence(ctx, r)});
        continue;
      }
      // Names declared inside the body are not checked (they move with it).
      auto declared = spanOf(r->getDecl(), ctx);
      if (declared && declared->file == textSpan->file && declared->begin >= textSpan->begin &&
          declared->begin < textSpan->end)
        continue;
      b.names[offset] = nameKey(ctx, r->getDecl());
    }
    for (Body::Param &p : b.params)
      if (p.uses != 1)
        p.once = false;
    if (ret && ret->HasSideEffects(ctx, /*IncludePossibleEffects=*/true))
      b.sideEffects = true;
  }

  Call analyzeCall(clang::ASTContext &ctx, const clang::CallExpr *call, const clang::DeclRefExpr *r, unsigned at) {
    Call c;
    const clang::SourceManager &sm = ctx.getSourceManager();
    c.atCursor = cursor_ && at <= *cursor_ && *cursor_ <= at + a_.name.size();
    auto span = rangeOf(call, sm, ctx.getLangOpts());
    if (!span) {
      c.refuse = "the call is written by a macro";
      c.span = Span{a_.mainFile, at, at};
      return c;
    }
    c.span = Span{a_.mainFile, span->first, span->second};
    c.minPrec = minPrecedence(ctx, call);
    // A statement of its own?
    auto ps = ctx.getParents(*call);
    if (!ps.empty() && ps[0].get<clang::CompoundStmt>()) {
      c.statement = true;
      unsigned e = span->second;
      while (e < text_.size() && (text_[e] == ' ' || text_[e] == '\t'))
        ++e;
      if (e < text_.size() && text_[e] == ';')
        c.span.end = e + 1;
      else
        c.statement = false;
    }
    unsigned lineStart = lineStartOf(text_, c.span.begin);
    c.indent = indentOf(text_, c.span.begin);
    if (!llvm::StringRef(text_).slice(lineStart, c.span.begin).trim().empty())
      c.indent += "  ";
    const auto *callee = call->getDirectCallee();
    for (unsigned i = 0; i < call->getNumArgs(); ++i) {
      const clang::Expr *arg = call->getArg(i);
      if (llvm::isa<clang::CXXDefaultArgExpr>(arg)) {
        c.refuse = "the call uses a default argument";
        return c;
      }
      auto s = rangeOf(arg, sm, ctx.getLangOpts());
      if (!s) {
        c.refuse = "an argument is written by a macro";
        return c;
      }
      Call::Arg a;
      a.text = text_.substr(s->first, s->second - s->first);
      a.precedence = precedence(arg);
      a.sideEffects = arg->HasSideEffects(ctx, /*IncludePossibleEffects=*/true);
      const clang::Expr *w = asWritten(arg);
      a.glvalue = w->isGLValue();
      a.designates = designates(w);
      if (callee && i < callee->getNumParams())
        a.sameType = sameType(ctx, callee->getParamDecl(i)->getType(), w->getType());
      Collector names;
      names.TraverseStmt(const_cast<clang::Expr *>(arg));
      for (const clang::Expr *x : names.exprs)
        if (const auto *ref = llvm::dyn_cast<clang::DeclRefExpr>(x))
          if (!ref->getLocation().isMacroID() && sm.isInMainFile(ref->getLocation())) {
            unsigned o = sm.getFileOffset(ref->getLocation());
            if (o >= s->first && o < s->second)
              a.names[o - s->first] = nameKey(ctx, ref->getDecl());
          }
      c.args.push_back(std::move(a));
    }
    return c;
  }

  FunctionAnalysis &a_;
  std::optional<unsigned> cursor_;
  const std::string &text_;
};

/// After inlining: every name in an inlined copy refers to what it referred
/// to before.
class FunctionChecker : public clang::ASTConsumer {
public:
  FunctionChecker(const std::map<unsigned, std::string> &expected,
                  std::function<std::optional<unsigned>(unsigned)> toBefore, std::vector<std::string> &clashes)
      : expected_(expected), toBefore_(std::move(toBefore)), clashes_(clashes) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct Refs : MainFileVisitor<Refs> {
      using MainFileVisitor::MainFileVisitor;
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        all.push_back(r);
        return true;
      }
      std::vector<const clang::DeclRefExpr *> all;
    } refs(ctx);
    refs.TraverseAST(ctx);
    const clang::SourceManager &sm = ctx.getSourceManager();
    for (const clang::DeclRefExpr *r : refs.all) {
      if (r->getLocation().isMacroID() || !sm.isInMainFile(r->getLocation()))
        continue;
      auto want = expected_.find(sm.getFileOffset(r->getLocation()));
      if (want == expected_.end())
        continue;
      if (nameKey(ctx, r->getDecl(), toBefore_) != want->second)
        clashes_.push_back("'" + r->getDecl()->getNameAsString() + "' would refer to another declaration there");
    }
  }

private:
  const std::map<unsigned, std::string> &expected_;
  std::function<std::optional<unsigned>(unsigned)> toBefore_;
  std::vector<std::string> &clashes_;
};

struct Replacement {
  std::string text;
  std::map<unsigned, std::string> expected; // offset in text → name key
};

/// The text that replaces `c`, or why there is none.
llvm::Expected<Replacement> replace(const Body &b, const Call &c, const std::string &cxxVoid) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  if (c.args.size() != b.params.size())
    return fail("the call has " + std::to_string(c.args.size()) + " arguments for " +
                std::to_string(b.params.size()) + " parameters");
  if (b.statements && !c.statement)
    return fail("a void function's call is inlined only where it is a statement of its own");
  // Which parameters are substituted, which become locals.
  std::vector<bool> substitute(b.params.size(), true);
  for (size_t i = 0; i < b.params.size(); ++i) {
    const Body::Param &p = b.params[i];
    const Call::Arg &a = c.args[i];
    std::string why;
    if (p.reference && !p.type.getNonReferenceType().isConstQualified()) {
      if (!a.designates || !a.sameType)
        why = "argument '" + a.text + "' is bound to the reference parameter '" + p.name +
              "' but is not a variable of its type";
    } else if (p.written) {
      why = "the function changes its parameter '" + p.name + "'";
    } else if (!a.sameType) {
      why = "argument '" + a.text + "' is converted to the type of '" + p.name + "'";
    } else if (a.sideEffects && !(p.once && !b.sideEffects)) {
      why = "argument '" + a.text + "' has side effects and '" + p.name + "' is used " +
            (p.uses == 1 ? "where it may not run exactly once" : std::to_string(p.uses) + " times");
    }
    if (why.empty())
      continue;
    if (!b.statements)
      return fail(why);
    substitute[i] = false; // a local: T name = arg;
  }

  Replacement r;
  std::string body;
  std::map<unsigned, std::string> expected;
  size_t at = 0;
  std::vector<Body::Use> uses = b.uses;
  std::sort(uses.begin(), uses.end(), [](const Body::Use &x, const Body::Use &y) { return x.offset < y.offset; });
  auto names = b.names;
  for (const Body::Use &u : uses) {
    for (auto it = names.lower_bound(static_cast<unsigned>(at)); it != names.end() && it->first < u.offset; ++it)
      expected[static_cast<unsigned>(body.size() + it->first - at)] = it->second;
    body.append(b.text, at, u.offset - at);
    if (substitute[u.param]) {
      const Call::Arg &a = c.args[u.param];
      bool parens = a.precedence < u.minPrec;
      if (parens)
        body += "(";
      for (const auto &[o, key] : a.names)
        expected[static_cast<unsigned>(body.size() + o)] = key;
      body += a.text;
      if (parens)
        body += ")";
    } else {
      body += b.params[u.param].name;
    }
    at = u.offset + b.params[u.param].name.size();
  }
  for (auto it = names.lower_bound(static_cast<unsigned>(at)); it != names.end(); ++it)
    expected[static_cast<unsigned>(body.size() + it->first - at)] = it->second;
  body.append(b.text, at, std::string::npos);

  if (!b.statements) {
    bool parens = b.precedence < c.minPrec;
    r.text = parens ? "(" + body + ")" : body;
    for (const auto &[o, key] : expected)
      r.expected[o + (parens ? 1 : 0)] = key;
    return r;
  }

  // Statements: unused arguments with side effects still run; locals for
  // the parameters not substituted; braces when anything is declared.
  std::string prefix;
  std::map<unsigned, std::string> prefixNames;
  bool declares = b.locals;
  for (size_t i = 0; i < b.params.size(); ++i) {
    const Call::Arg &a = c.args[i];
    if (!substitute[i]) {
      std::string line = b.params[i].declared + " = ";
      for (const auto &[o, key] : a.names)
        prefixNames[static_cast<unsigned>(prefix.size() + line.size() + o)] = key;
      prefix += line + a.text + ";\n";
      declares = true;
    } else if (b.params[i].uses == 0 && a.sideEffects) {
      std::string line = cxxVoid + "(";
      for (const auto &[o, key] : a.names)
        prefixNames[static_cast<unsigned>(prefix.size() + line.size() + o)] = key;
      prefix += line + a.text + ");\n";
    }
  }
  // Re-indent: the body's lines at the call's indentation (one level in
  // within braces).
  std::string all = prefix + body;
  std::map<unsigned, std::string> allNames = prefixNames;
  for (const auto &[o, key] : expected)
    allNames[static_cast<unsigned>(prefix.size() + o)] = key;
  std::vector<std::pair<std::string, unsigned>> lines; // text, offset in `all`
  for (size_t start = 0; start <= all.size();) {
    size_t nl = all.find('\n', start);
    if (nl == std::string::npos)
      nl = all.size();
    lines.push_back({all.substr(start, nl - start), static_cast<unsigned>(start)});
    start = nl + 1;
  }
  // The body's first line starts after its indentation; the others keep
  // theirs relative to the least indented one.
  size_t common = std::string::npos;
  size_t bodyFirst = std::count(prefix.begin(), prefix.end(), '\n');
  for (size_t i = bodyFirst + 1; i < lines.size(); ++i) {
    const std::string &l = lines[i].first;
    size_t n = l.find_first_not_of(" \t");
    if (n != std::string::npos)
      common = std::min(common, n);
  }
  if (common == std::string::npos)
    common = 0;
  std::string inner = declares ? c.indent + "  " : c.indent;
  std::string out = declares ? "{\n" : "";
  for (size_t i = 0; i < lines.size(); ++i) {
    std::string l = lines[i].first;
    unsigned cut = 0;
    if (i > bodyFirst)
      cut = static_cast<unsigned>(std::min(common, l.find_first_not_of(" \t") == std::string::npos
                                                       ? l.size()
                                                       : l.find_first_not_of(" \t")));
    bool first = out.empty();
    std::string lead = first ? "" : (l.size() > cut ? inner : "");
    unsigned base = static_cast<unsigned>(out.size() + lead.size());
    for (const auto &[o, key] : allNames)
      if (o >= lines[i].second + cut && o < lines[i].second + l.size())
        r.expected[base + o - lines[i].second - cut] = key;
    out += lead + l.substr(cut);
    if (i + 1 < lines.size())
      out += "\n";
  }
  if (declares)
    out += "\n" + c.indent + "}";
  r.text = out;
  return r;
}

} // namespace

/// inline/plan on a function (from planInline, with its USR).
llvm::Expected<json::Value> planInlineFunction(Engine &engine, const json::Object &params,
                                               const std::string &target, const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string file = params.getString("file").value_or("").str();
  unsigned cursor = static_cast<unsigned>(std::max<int64_t>(0, params.getInteger("offset").value_or(0)));
  bool all = params.getBoolean("all").value_or(true);
  std::vector<Overlay> overlays = parseOverlays(params);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto configs = tasksFor(engine, params, fallback);
  if (!configs)
    return configs.takeError();
  // Candidate files (the target first) × configurations.
  std::vector<std::string> files{file};
  std::set<std::string> keys{fileKey(file)};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString(); f && keys.insert(fileKey(*f)).second)
        files.push_back(f->str());
  struct Job {
    Task task;
    std::string file;
  };
  std::vector<Job> jobs;
  for (const Task &t : *configs)
    for (const auto &f : files)
      jobs.push_back({t, f});
  std::map<std::string, std::string> texts, paths; // key → text, path
  for (const auto &f : files) {
    texts[fileKey(f)] = fileText(overlays, f);
    paths[fileKey(f)] = f;
  }

  std::vector<FunctionAnalysis> analyses(jobs.size());
  for (size_t i = 0; i < jobs.size() && !cancelled; ++i) {
    FunctionAnalysis &a = analyses[i];
    a.target = target;
    a.mainFile = fileKey(jobs[i].file);
    const std::string &text = texts[a.mainFile];
    std::optional<unsigned> at;
    if (a.mainFile == fileKey(file))
      at = cursor;
    a.errors = run(jobs[i].task, jobs[i].file, overlays,
                   [&] { return std::make_unique<FunctionInliner>(a, at, text); });
  }
  if (cancelled)
    return fail("cancelled");

  const Body *body = nullptr;
  std::string name;
  for (const auto &a : analyses) {
    if (!a.name.empty())
      name = a.name;
    if (a.body.found && !body)
      body = &a.body;
  }
  if (!body)
    return fail("the definition of '" + (name.empty() ? std::string("the function") : name) +
                "' is not in the files searched");
  if (!body->refuse.empty())
    return fail("Cannot inline '" + name + "': " + body->refuse + ".");
  auto where = [&](const Span &s) {
    auto t = texts.find(s.file);
    std::string path = paths.count(s.file) ? paths[s.file] : s.file;
    return llvm::sys::path::filename(path).str() + ":" +
           std::to_string(t != texts.end() ? lineOf(t->second, s.begin) : 0);
  };

  // The calls to inline (each once, from the first configuration that has it).
  std::map<std::pair<std::string, unsigned>, const Call *> calls;
  bool cursorCall = false;
  for (const auto &a : analyses)
    for (const Call &c : a.calls) {
      if (!all && !c.atCursor)
        continue;
      cursorCall = cursorCall || c.atCursor;
      calls.emplace(std::make_pair(c.span.file, c.span.begin), &c);
    }
  if (!all && !cursorCall)
    return fail("Place the cursor on a call of '" + name + "' to inline only that call.");
  if (calls.empty())
    return fail("'" + name + "' is not called in the files searched.");
  std::string cxxVoid = llvm::StringRef(file).ends_with(".c") ? "(void)" : "static_cast<void>";
  struct Edit {
    unsigned offset, length;
    std::string text;
    std::map<unsigned, std::string> expected;
  };
  std::map<std::string, std::vector<Edit>> edits; // file → edits
  for (const auto &[key, c] : calls) {
    if (!c->refuse.empty())
      return fail("Cannot inline the call at " + where(c->span) + ": " + c->refuse + ".");
    auto r = replace(*body, *c, cxxVoid);
    if (!r)
      return fail("Cannot inline the call at " + where(c->span) + ": " + llvm::toString(r.takeError()) + ".");
    edits[c->span.file].push_back({c->span.begin, c->span.end - c->span.begin, r->text, r->expected});
  }

  // The function goes when nothing else uses it.
  json::Array notes;
  std::set<std::string> kept;
  if (all) {
    // A stray name in one configuration that another compiles is fine.
    std::map<std::pair<std::string, unsigned>, size_t> strayCount;
    std::map<std::string, size_t> parses;
    for (const auto &a : analyses) {
      if (!a.parsed)
        continue;
      ++parses[a.mainFile];
      for (unsigned s : a.stray)
        ++strayCount[{a.mainFile, s}];
    }
    for (const auto &a : analyses)
      for (const Span &o : a.others)
        kept.insert("it is used other than by a call at " + where(o));
    for (const auto &[pos, n] : strayCount)
      if (n == parses[pos.first])
        kept.insert("its name appears at " + where(Span{pos.first, pos.second, pos.second}) +
                    " in code no configuration compiles or in a macro");
  }
  if (all && kept.empty()) {
    std::set<std::pair<std::string, unsigned>> seen;
    for (const auto &a : analyses)
      for (const Span &d : a.body.declarations) {
        if (!seen.insert({d.file, d.begin}).second)
          continue;
        if (!texts.count(d.file)) {
          kept.insert("it is declared in " + d.file + ", which is not among the files searched");
          continue;
        }
        const std::string &t = texts[d.file];
        unsigned e = d.end;
        while (e < t.size() && (t[e] == ' ' || t[e] == '\t'))
          ++e;
        if (e < t.size() && t[e] == ';')
          ++e;
        // Whole lines, with the comment directly above.
        unsigned b = lineStartOf(t, d.begin);
        if (!llvm::StringRef(t).slice(b, d.begin).trim().empty())
          b = d.begin;
        while (b > 0) {
          unsigned prev = lineStartOf(t, b - 1);
          llvm::StringRef line = llvm::StringRef(t).slice(prev, b).trim();
          if (!line.starts_with("//"))
            break;
          b = prev;
        }
        while (e < t.size() && (t[e] == ' ' || t[e] == '\t'))
          ++e;
        if (e < t.size() && t[e] == '\r')
          ++e;
        if (e < t.size() && t[e] == '\n')
          ++e;
        // One of two blank lines it would leave.
        bool blankBefore = b >= 2 && t[b - 1] == '\n' && t[b - 2] == '\n';
        if ((blankBefore || b == 0) && e < t.size() && t[e] == '\n')
          ++e;
        else if (e >= t.size() && blankBefore)
          --b;
        edits[d.file].push_back({b, e - b, "", {}});
      }
  }
  for (const auto &why : kept) {
    notes.push_back(note("kept", "warning", "'" + name + "' is kept: " + why + "."));
    break;
  }

  // Apply, and check the result.
  std::vector<Overlay> after = overlays;
  json::Array editList;
  std::map<std::string, std::map<unsigned, std::string>> expected; // file → after-offset → key
  std::map<std::string, std::function<std::optional<unsigned>(unsigned)>> toBefore;
  for (auto &[key, es] : edits) {
    std::sort(es.begin(), es.end(), [](const Edit &a, const Edit &b) { return a.offset < b.offset; });
    for (size_t i = 1; i < es.size(); ++i)
      if (es[i].offset < es[i - 1].offset + es[i - 1].length)
        return fail("Cannot inline: a call is inside another inlined call or the function (" +
                    where(Span{key, es[i].offset, es[i].offset}) + ").");
    const std::string &text = texts[key];
    std::string out;
    struct Shift {
      unsigned afterBegin, afterEnd, beforeEnd;
    };
    std::vector<Shift> shifts;
    unsigned at = 0;
    for (const Edit &e : es) {
      out.append(text, at, e.offset - at);
      unsigned start = static_cast<unsigned>(out.size());
      for (const auto &[o, k] : e.expected)
        expected[key][start + o] = k;
      out += e.text;
      shifts.push_back({start, static_cast<unsigned>(out.size()), e.offset + e.length});
      at = e.offset + e.length;
      editList.push_back(json::Object{{"path", paths.count(key) ? paths[key] : key},
                                      {"offset", static_cast<int64_t>(e.offset)},
                                      {"length", static_cast<int64_t>(e.length)},
                                      {"newText", e.text},
                                      {"kind", "code"},
                                      {"selected", true}});
    }
    out.append(text, at, std::string::npos);
    toBefore[key] = [shifts](unsigned a) -> std::optional<unsigned> {
      long delta = 0;
      for (const Shift &s : shifts) {
        if (a < s.afterBegin)
          break;
        if (a < s.afterEnd)
          return std::nullopt;
        delta = static_cast<long>(s.beforeEnd) - static_cast<long>(s.afterEnd);
      }
      return static_cast<unsigned>(static_cast<long>(a) + delta);
    };
    std::string path = paths.count(key) ? paths[key] : key;
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({path, out});
  }

  std::vector<std::string> clashes;
  std::set<std::string> reported;
  static const std::map<unsigned, std::string> none;
  for (size_t i = 0; i < jobs.size() && !cancelled; ++i) {
    if (!analyses[i].parsed)
      continue;
    const std::string &key = analyses[i].mainFile;
    auto exp = expected.find(key);
    auto tb = toBefore.count(key) ? toBefore[key] : std::function<std::optional<unsigned>(unsigned)>(
                                                         [](unsigned a) { return std::optional<unsigned>(a); });
    std::vector<Error> errors = run(jobs[i].task, jobs[i].file, after, [&] {
      return std::make_unique<FunctionChecker>(exp != expected.end() ? exp->second : none, tb, clashes);
    });
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[f, line, msg] : analyses[i].errors)
      old.insert({f, msg});
    for (const auto &[f, line, msg] : errors) {
      auto found = old.find({f, msg});
      if (found != old.end()) {
        old.erase(found);
        continue;
      }
      std::string text = llvm::sys::path::filename(f).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(text).second)
        notes.push_back(note("newError", "warning", "After inlining: " + text, paths.count(f) ? paths[f] : f));
    }
  }
  if (cancelled)
    return fail("cancelled");
  if (!clashes.empty())
    notes.push_back(note("clash", "blocker", "Cannot inline here: " + clashes.front() + ".", file));
  if (!reported.empty())
    notes.push_back(
        note("compile", "blocker", "The inlined code does not compile (" + *reported.begin() + ").", file));

  json::Array parses, declarations;
  std::set<std::string> declFiles;
  for (const Span &d : body->declarations)
    declFiles.insert(paths.count(d.file) ? paths[d.file] : d.file);
  for (const auto &f : declFiles)
    declarations.push_back(f);
  for (size_t i = 0; i < jobs.size(); ++i)
    parses.push_back(json::Object{{"config", jobs[i].task.config},
                                  {"file", jobs[i].file},
                                  {"ok", analyses[i].parsed},
                                  {"errors", static_cast<int64_t>(analyses[i].errors.size())}});
  return json::Object{
      {"symbol", json::Object{{"name", name}, {"newName", ""}, {"kind", "function"}, {"declarations", std::move(declarations)}}},
      {"edits", std::move(editList)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
  };
}

} // namespace opcode
