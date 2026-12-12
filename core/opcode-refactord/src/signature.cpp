// Change signature (R2, ADR-023): signature/describe and signature/plan.
#include "signature.h"

#include "ast.h"

#include <clang/AST/Attr.h>
#include <clang/AST/ExprCXX.h>
#include <clang/AST/RawCommentList.h>
#include <clang/AST/RecursiveASTVisitor.h>
#include <clang/AST/TypeLoc.h>
#include <clang/Analysis/Analyses/ExprMutationAnalyzer.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Lex/Lexer.h>
#include <clang/Lex/PPCallbacks.h>
#include <clang/Lex/Preprocessor.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <cctype>
#include <map>
#include <optional>
#include <set>
#include <tuple>

namespace opcode {

namespace json = llvm::json;
using namespace ast;

namespace {

// ---------------------------------------------------------------------------
// What the units say

struct Where {
  std::string file, path; // key, path as Clang saw it
  unsigned offset = 0;
};

/// A token's place in a file: where it is written, also inside a macro
/// argument. None for a token from a macro body.
std::optional<Where> placeOf(const clang::SourceManager &sm, clang::SourceLocation loc) {
  if (loc.isInvalid())
    return std::nullopt;
  if (loc.isMacroID()) {
    clang::SourceLocation spelling = sm.getSpellingLoc(loc);
    if (sm.getFileLoc(loc) != spelling)
      return std::nullopt;
    loc = spelling;
  }
  auto [fid, offset] = sm.getDecomposedLoc(loc);
  auto entry = sm.getFileEntryRefForID(fid);
  if (!entry)
    return std::nullopt;
  llvm::SmallString<256> path(entry->getName());
  sm.getFileManager().makeAbsolutePath(path);
  return Where{fileKey(path), path.str().str(), offset};
}

/// [begin, end) of a node written in one file (macro arguments included).
std::optional<std::pair<Where, unsigned>> extentOf(const clang::SourceManager &sm, const clang::LangOptions &lo,
                                                  clang::SourceRange r) {
  clang::CharSourceRange c =
      clang::Lexer::makeFileCharRange(clang::CharSourceRange::getTokenRange(r), sm, lo);
  if (c.isInvalid())
    return std::nullopt;
  auto b = placeOf(sm, c.getBegin());
  auto e = sm.getDecomposedLoc(c.getEnd());
  if (!b || sm.getDecomposedLoc(c.getBegin()).first != e.first || e.second < b->offset)
    return std::nullopt;
  return std::make_pair(*b, e.second);
}

struct ParamInfo {
  std::string name, type, defaultText;
  unsigned begin = 0, end = 0;  // the whole parameter, its default included
  unsigned beforeDefault = 0;   // the end of the part without " = default"
  unsigned nameAt = 0;          // the name's offset (named parameters)
  bool hasDefault = false;      // written on this declaration
  std::string decayed;          // the type after array and function decay, when it differs
};

/// A use of `this` in a body, and its text once the body is outside the
/// class (member to free function, ADR-024): [begin, end) becomes `text`.
struct ThisUse {
  unsigned begin = 0, end = 0;
  std::string text; // "self." for `m` or `this->m`, "&self" for `this`, "self" for `*this`, "C::" before a static
  bool self = true; // `self` in `text` is the new parameter's name
};

/// The class of a free function's first parameter (free to member, ADR-024).
struct Owner {
  std::string cls, key, ns, file, path, indent, refuse;
  bool ptr = false, isConst = false, publicAtEnd = true, hasName = false, ownLine = true;
  unsigned close = 0; // where the member declaration goes: the start of the `}` line, or the `}`
};

/// One declaration or definition of a function, as written.
struct FnDecl {
  std::string usr, name, qualified, file, path;
  unsigned nameAt = 0, line = 0;
  bool definition = false, first = false, member = false, isStatic = false, isVirtual = false;
  bool cxx = true, constMember = false, noexceptSpec = false, nodiscardAttr = false;
  std::string refuse; // why this declaration cannot be changed
  unsigned lparen = 0, rparen = 0;
  std::vector<ParamInfo> params;
  bool variadic = false, voidList = false;
  unsigned voidBegin = 0, voidEnd = 0, ellipsis = 0;
  bool hasReturn = false;
  unsigned retBegin = 0, retEnd = 0;
  std::string returnType;
  bool constWritten = false;
  unsigned constBegin = 0, constEnd = 0;
  unsigned qualEnd = 0; // after ')' and its cv and ref qualifiers
  int exception = 0;    // 0 none written, 1 `noexcept`, 2 another specification
  unsigned excEnd = 0;
  bool nodiscardWritten = false;
  unsigned nodiscardBegin = 0, nodiscardEnd = 0;
  unsigned declBegin = 0;
  std::vector<std::vector<unsigned>> uses; // per parameter: its uses in the body
  std::vector<bool> usedInMacro;
  std::map<unsigned, std::string> bindings; // body: offset → what the name refers to
  std::vector<unsigned> throws;
  unsigned usesThis = 0; // the line of the body's first use of `this` (0: none)
  // For member to free function (ADR-024): the class, where it ends (after
  // its `};` line), the declaration's whole extent, the body, the comment.
  std::string cls, clsKey; // `class` or `struct`
  bool nestedClass = false;
  unsigned classEnd = 0, declEnd = 0, bodyBegin = 0, bodyEnd = 0, commentBegin = 0;
  bool hasComment = false, thisInMacro = false;
  std::vector<ThisUse> thisUses;
  std::vector<std::pair<std::string, unsigned>> nonPublic; // members the body uses that are not public
  Owner owner;                   // a free function's first parameter's class
  bool internal = false;         // `static` or in an anonymous namespace
  std::vector<ThisUse> selfUses; // the first parameter's uses, as uses of `this`
  // For a parameter object (ADR-023): the enclosing namespace, where a struct
  // goes before this declaration (or its outermost class), and which
  // parameters the body changes.
  std::string ns, indent;
  unsigned topBegin = 0;
  std::vector<bool> mutated;
  // For const pointer parameters (ADR-025): `T *` as written, T not const,
  // not a pointer or a function; and whether the body writes through it.
  std::vector<bool> plainPointer, pointeeMutated;
};

struct Arg {
  unsigned begin = 0, end = 0;
  std::string text;
  bool sideEffects = false;
};

struct CallSite {
  std::string usr, file, path, macro;
  std::string ns; // the namespace the call is in
  unsigned at = 0, rparen = 0, line = 0;
  bool inMacro = false, written = true;
  std::vector<Arg> args; // the written ones
  // The callee: 0 a name, 1 through an object (`o.f`, `p->f`), 2 a member
  // through the implicit this.
  int form = 0;
  unsigned objBegin = 0, objEnd = 0;
  bool arrow = false, objSideEffects = false;
};

struct Mention {
  std::string file, path;
  unsigned at = 0, line = 0;
  std::string usr;                     // a named use (address taken)
  std::vector<std::string> candidates; // a dependent call: what it may call
};

/// A declaration with the name of a new struct.
struct Taken {
  std::string ns, path;
  unsigned line = 0;
  bool member = false;
};

/// What one translation unit in one configuration says.
struct Unit {
  std::string config, file;
  std::vector<Error> errors;
  std::vector<FnDecl> decls;
  std::set<std::pair<std::string, std::string>> edges; // override → overridden
  std::vector<CallSite> calls;
  std::vector<Mention> addresses, dependent;
  std::map<std::string, std::vector<std::pair<unsigned, unsigned>>> skipped;
  std::map<std::string, std::string> paths;
  std::vector<Taken> taken;
  bool cxx = true;
  // At the cursor (the first parse).
  std::string target, targetName, refuse;
};

std::string refusal(const clang::FunctionDecl *f, const clang::SourceManager &sm) {
  if (llvm::isa<clang::CXXConstructorDecl>(f))
    return "constructors are not supported yet";
  if (llvm::isa<clang::CXXDestructorDecl>(f))
    return "a destructor has no parameters to change";
  if (llvm::isa<clang::CXXConversionDecl>(f))
    return "a conversion function has no parameters to change";
  if (f->isOverloadedOperator() || f->getLiteralIdentifier())
    return "operators keep their signatures";
  if (const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(f); m && m->getParent()->isLambda())
    return "lambdas are not supported";
  if (f->getTemplatedKind() != clang::FunctionDecl::TK_NonTemplate || f->getDescribedFunctionTemplate() ||
      f->isDependentContext())
    return "function templates and members of class templates are not supported yet";
  if (f->isMain())
    return "the signature of main is fixed";
  if (f->getBuiltinID())
    return "it is a builtin";
  if (sm.isInSystemHeader(f->getLocation()))
    return "it is declared in a system header";
  return {};
}

std::string trim(llvm::StringRef s) { return s.trim().str(); }

/// The namespace `dc` is in, like `geo::detail` (anonymous ones left out:
/// their names are visible outside).
std::string nsOf(const clang::DeclContext *dc) {
  std::vector<std::string> parts;
  for (; dc; dc = dc->getParent())
    if (const auto *n = llvm::dyn_cast<clang::NamespaceDecl>(dc); n && !n->isAnonymousNamespace())
      parts.push_back(n->getName().str());
  std::string out;
  for (auto it = parts.rbegin(); it != parts.rend(); ++it)
    out += (out.empty() ? "" : "::") + *it;
  return out;
}

/// The keys of the names a body uses (offset → key): the function's
/// parameters by index, its other locals by their declaration's offset,
/// everything else by USR.
struct BodyNames : clang::RecursiveASTVisitor<BodyNames> {
  BodyNames(const clang::FunctionDecl *f, const clang::SourceManager &sm, const std::string &file, FnDecl *d,
            std::map<unsigned, std::string> &out)
      : f_(f), sm_(sm), file_(file), d_(d), out_(out) {}

  // Functions of the changed name are left to the call check: their USRs
  // change with their parameter types.
  std::string keyOf(const clang::ValueDecl *v) {
    if (const auto *fn = llvm::dyn_cast<clang::FunctionDecl>(v);
        fn && fn->getDeclName().isIdentifier() && f_->getDeclName().isIdentifier() && fn->getName() == f_->getName())
      return "fn";
    if (const auto *p = llvm::dyn_cast<clang::ParmVarDecl>(v); p && p->getDeclContext() == f_)
      return "param:" + std::to_string(p->getFunctionScopeIndex());
    if (const auto *var = llvm::dyn_cast<clang::VarDecl>(v); var && var->isLocalVarDeclOrParm()) {
      auto w = placeOf(sm_, var->getLocation());
      return w ? "local:" + std::to_string(w->offset) : "local";
    }
    return declUsr(v);
  }
  void add(const clang::ValueDecl *v, clang::SourceLocation loc) {
    auto w = placeOf(sm_, loc);
    const auto *p = llvm::dyn_cast<clang::ParmVarDecl>(v);
    bool own = p && p->getDeclContext() == f_;
    if (own && d_ && p->getFunctionScopeIndex() < d_->uses.size()) {
      if (w && w->file == file_)
        d_->uses[p->getFunctionScopeIndex()].push_back(w->offset);
      else
        d_->usedInMacro[p->getFunctionScopeIndex()] = true;
    }
    if (w && w->file == file_)
      out_[w->offset] = keyOf(v);
  }
  bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
    add(r->getDecl(), r->getLocation());
    if (d_ && firstParam(r) && !handledParam_.count(r))
      if (auto w = here(r->getLocation())) {
        bool ptr = r->getDecl()->getType()->isPointerType();
        d_->selfUses.push_back({*w, *w + static_cast<unsigned>(r->getDecl()->getName().size()), ptr ? "this" : "*this",
                                false});
      }
    if (d_)
      if (const clang::CXXRecordDecl *rec = recordOf(r->getDecl())) {
        access(r->getDecl(), r->getLocation());
        // A static member or an enumerator of the class, unqualified: once
        // the body is outside the class, it needs the class's name.
        if (!r->hasQualifier() && rec->getIdentifier())
          if (auto w = here(r->getLocation()))
            d_->thisUses.push_back({*w, *w, rec->getName().str() + "::", false});
      }
    return true;
  }
  bool VisitMemberExpr(clang::MemberExpr *m) {
    add(m->getMemberDecl(), m->getMemberLoc());
    if (!d_)
      return true;
    if (const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(m->getBase()->IgnoreParenImpCasts()); r && firstParam(r)) {
      auto pw = here(r->getLocation());
      auto mw = here(m->getMemberLoc());
      std::string between = pw && mw && *mw > *pw ? squeeze(text().substr(*pw, *mw - *pw)) : "";
      std::string name = r->getDecl()->getName().str();
      if (between == name + "." || between == name + "->") {
        handledParam_.insert(r);
        d_->selfUses.push_back({*pw, *mw, "this->", false});
      }
    }
    if (recordOf(m->getMemberDecl()))
      access(m->getMemberDecl(), m->getMemberLoc());
    const auto *t = llvm::dyn_cast<clang::CXXThisExpr>(m->getBase()->IgnoreParenImpCasts());
    if (!t)
      return true;
    auto mw = here(m->getMemberLoc());
    if (!mw)
      return true;
    if (t->isImplicit()) {
      handled_.insert(t);
      d_->thisUses.push_back({*mw, *mw, "self."});
      return true;
    }
    auto tw = here(t->getLocation());
    if (tw && llvm::StringRef(squeeze(text().substr(*tw, *mw - *tw))) == "this->") {
      handled_.insert(t);
      d_->thisUses.push_back({*tw, *mw, "self."});
    }
    return true;
  }
  bool VisitUnaryOperator(clang::UnaryOperator *u) {
    if (d_ && (u->getOpcode() == clang::UO_Deref || u->getOpcode() == clang::UO_AddrOf))
      if (const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(u->getSubExpr()->IgnoreParens()); r && firstParam(r)) {
        bool ptr = r->getDecl()->getType()->isPointerType();
        bool deref = u->getOpcode() == clang::UO_Deref;
        auto ow = here(u->getOperatorLoc());
        auto pw = here(r->getLocation());
        std::string name = r->getDecl()->getName().str();
        if (ow && pw && (deref == ptr) &&
            squeeze(text().substr(*ow, *pw + name.size() - *ow)) == (deref ? "*" : "&") + name) {
          handledParam_.insert(r);
          d_->selfUses.push_back({*ow, *pw + static_cast<unsigned>(name.size()), deref ? "*this" : "this", false});
        }
      }
    if (!d_ || u->getOpcode() != clang::UO_Deref)
      return true;
    const auto *t = llvm::dyn_cast<clang::CXXThisExpr>(u->getSubExpr()->IgnoreParens());
    if (!t || t->isImplicit())
      return true;
    auto ow = here(u->getOperatorLoc());
    auto tw = here(t->getLocation());
    if (ow && tw && squeeze(text().substr(*ow, *tw + 4 - *ow)) == "*this") {
      handled_.insert(t);
      d_->thisUses.push_back({*ow, *tw + 4, "self"});
    }
    return true;
  }
  bool VisitCXXThisExpr(clang::CXXThisExpr *t) {
    if (d_ && !d_->usesThis)
      d_->usesThis = sm_.getPresumedLineNumber(sm_.getFileLoc(t->getLocation()));
    if (d_ && !t->isImplicit() && !handled_.count(t)) {
      if (auto w = here(t->getLocation()))
        d_->thisUses.push_back({*w, *w + 4, "&self"});
    } else if (d_ && t->isImplicit() && !handled_.count(t)) {
      d_->thisInMacro = true; // an implicit this we cannot place
    }
    return true;
  }
  bool VisitCXXThrowExpr(clang::CXXThrowExpr *t) {
    if (d_)
      if (auto w = placeOf(sm_, t->getThrowLoc()))
        d_->throws.push_back(w->offset);
    return true;
  }

  /// The class a member (or an enumerator of an unscoped enum in a class)
  /// belongs to; null for anything else, and for local classes.
  static const clang::CXXRecordDecl *recordOf(const clang::ValueDecl *v) {
    if (llvm::isa<clang::ParmVarDecl>(v))
      return nullptr;
    const clang::DeclContext *dc = v->getDeclContext();
    if (const auto *e = llvm::dyn_cast<clang::EnumDecl>(dc); e && !e->isScoped())
      dc = e->getDeclContext();
    const auto *rec = llvm::dyn_cast<clang::CXXRecordDecl>(dc);
    return rec && !rec->isLocalClass() && !rec->isLambda() ? rec : nullptr;
  }
  void access(const clang::NamedDecl *v, clang::SourceLocation loc) {
    clang::AccessSpecifier a = v->getAccess();
    if (const auto *e = llvm::dyn_cast<clang::EnumConstantDecl>(v))
      if (const auto *ed = llvm::dyn_cast<clang::EnumDecl>(e->getDeclContext()))
        a = ed->getAccess();
    if (a == clang::AS_private || a == clang::AS_protected)
      d_->nonPublic.push_back({v->getNameAsString(), sm_.getPresumedLineNumber(sm_.getFileLoc(loc))});
  }
  std::optional<unsigned> here(clang::SourceLocation loc) {
    auto w = placeOf(sm_, loc);
    if (w && w->file == file_)
      return w->offset;
    d_->thisInMacro = true;
    return std::nullopt;
  }
  llvm::StringRef text() { return sm_.getBufferData(sm_.getFileID(sm_.getFileLoc(f_->getLocation()))); }
  /// A use of a free function's first parameter.
  bool firstParam(const clang::DeclRefExpr *r) const {
    const auto *p = llvm::dyn_cast<clang::ParmVarDecl>(r->getDecl());
    return p && !llvm::isa<clang::CXXMethodDecl>(f_) && p->getDeclContext() == f_ && p->getFunctionScopeIndex() == 0;
  }

  const clang::FunctionDecl *f_;
  const clang::SourceManager &sm_;
  std::string file_;
  FnDecl *d_;
  std::map<unsigned, std::string> &out_;
  std::set<const clang::CXXThisExpr *> handled_;
  std::set<const clang::DeclRefExpr *> handledParam_;
};

class Visitor : public clang::RecursiveASTVisitor<Visitor> {
public:
  Visitor(clang::ASTContext &ctx, Unit &u, const std::string &name, const std::string &avoid,
          std::optional<unsigned> cursor)
      : ctx_(ctx), sm_(ctx.getSourceManager()), lo_(ctx.getLangOpts()), u_(u), name_(name), avoid_(avoid),
        cursor_(cursor) {
    if (auto entry = sm_.getFileEntryRefForID(sm_.getMainFileID())) {
      llvm::SmallString<256> path(entry->getName());
      sm_.getFileManager().makeAbsolutePath(path);
      main_ = fileKey(path);
    }
  }

  bool TraverseDecl(clang::Decl *d) {
    auto *dc = llvm::dyn_cast_or_null<clang::DeclContext>(d);
    if (dc)
      contexts_.push_back(dc);
    bool r = clang::RecursiveASTVisitor<Visitor>::TraverseDecl(d);
    if (dc)
      contexts_.pop_back();
    return r;
  }

  // A declaration named like the new struct of a parameter object.
  bool VisitNamedDecl(clang::NamedDecl *d) {
    if (avoid_.empty() || d->isImplicit() || !d->getDeclName().isIdentifier() || d->getName() != avoid_ ||
        sm_.isInSystemHeader(d->getLocation()))
      return true;
    Taken t;
    t.member = d->getDeclContext()->isRecord();
    t.ns = nsOf(d->getDeclContext());
    auto w = placeOf(sm_, sm_.getFileLoc(d->getLocation()));
    t.path = w ? w->path : "";
    t.line = sm_.getPresumedLineNumber(sm_.getFileLoc(d->getLocation()));
    u_.taken.push_back(std::move(t));
    return true;
  }

  bool VisitFunctionDecl(clang::FunctionDecl *f) {
    atCursor(f, f->getLocation());
    if (!named(f) || f->isImplicit() || sm_.isInSystemHeader(f->getLocation()))
      return true;
    if (const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(f))
      for (const clang::CXXMethodDecl *o : m->overridden_methods())
        u_.edges.insert({declUsr(m), declUsr(o)});
    u_.decls.push_back(describe(f));
    return true;
  }

  bool VisitCallExpr(clang::CallExpr *c) {
    if (llvm::isa<clang::CXXOperatorCallExpr>(c))
      return true;
    const clang::Expr *callee = c->getCallee()->IgnoreParenImpCasts();
    const clang::NamedDecl *d = nullptr;
    const clang::MemberExpr *member = nullptr;
    clang::SourceLocation at;
    if (const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(callee)) {
      d = r->getDecl();
      at = r->getLocation();
      called_.insert(r);
    } else if (const auto *m = llvm::dyn_cast<clang::MemberExpr>(callee)) {
      d = m->getMemberDecl();
      at = m->getMemberLoc();
      called_.insert(m);
      member = m;
    }
    const auto *f = llvm::dyn_cast_or_null<clang::FunctionDecl>(d);
    if (!f || !named(f))
      return true;
    CallSite cs;
    cs.usr = declUsr(f);
    cs.ns = contexts_.empty() ? "" : nsOf(contexts_.back());
    auto w = placeOf(sm_, at);
    if (!w) {
      cs.inMacro = true;
      cs.macro = clang::Lexer::getImmediateMacroName(at, sm_, lo_).str();
      w = placeOf(sm_, sm_.getExpansionLoc(at));
      if (!w)
        return true;
    }
    cs.file = w->file;
    cs.path = w->path;
    cs.at = w->offset;
    cs.line = sm_.getPresumedLineNumber(sm_.getFileLoc(at));
    u_.paths[cs.file] = cs.path;
    auto rp = placeOf(sm_, c->getRParenLoc());
    if (!rp || rp->file != cs.file)
      cs.written = false;
    else
      cs.rparen = rp->offset;
    if (member && member->isImplicitAccess()) {
      cs.form = 2;
    } else if (member) {
      cs.form = 1;
      cs.arrow = member->isArrow();
      cs.objSideEffects = member->getBase()->HasSideEffects(ctx_);
      auto e = extentOf(sm_, lo_, member->getBase()->getSourceRange());
      if (e && e->first.file == cs.file) {
        cs.objBegin = e->first.offset;
        cs.objEnd = e->second;
      } else {
        cs.written = false;
      }
    }
    for (unsigned i = 0; i < c->getNumArgs(); ++i) {
      const clang::Expr *a = c->getArg(i);
      if (llvm::isa<clang::CXXDefaultArgExpr>(a))
        break;
      auto e = extentOf(sm_, lo_, a->getSourceRange());
      if (!e || e->first.file != cs.file) {
        cs.written = false;
        continue;
      }
      Arg arg;
      arg.begin = e->first.offset;
      arg.end = e->second;
      arg.text = sm_.getBufferData(sm_.getFileID(sm_.getFileLoc(a->getBeginLoc())))
                     .substr(arg.begin, arg.end - arg.begin)
                     .str();
      arg.sideEffects = a->HasSideEffects(ctx_);
      cs.args.push_back(std::move(arg));
    }
    u_.calls.push_back(std::move(cs));
    return true;
  }

  bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
    atCursor(r->getDecl(), r->getLocation());
    mention(r, r->getDecl(), r->getLocation());
    return true;
  }
  bool VisitMemberExpr(clang::MemberExpr *m) {
    atCursor(m->getMemberDecl(), m->getMemberLoc());
    mention(m, m->getMemberDecl(), m->getMemberLoc());
    return true;
  }
  bool VisitOverloadExpr(clang::OverloadExpr *e) {
    if (!e->getName().isIdentifier() || e->getName().getAsIdentifierInfo()->getName() != name_)
      return true;
    Mention mn;
    for (const clang::NamedDecl *d : e->decls())
      mn.candidates.push_back(declUsr(d->getUnderlyingDecl()));
    dependent(mn, e->getNameLoc());
    return true;
  }
  bool VisitCXXDependentScopeMemberExpr(clang::CXXDependentScopeMemberExpr *e) {
    if (!e->getMember().isIdentifier() || e->getMember().getAsIdentifierInfo()->getName() != name_)
      return true;
    Mention mn;
    dependent(mn, e->getMemberLoc());
    return true;
  }

private:
  bool named(const clang::NamedDecl *d) const {
    return !name_.empty() && d->getDeclName().isIdentifier() && d->getName() == name_;
  }

  void atCursor(const clang::NamedDecl *d, clang::SourceLocation loc) {
    if (!cursor_ || !u_.target.empty())
      return;
    const auto *f = llvm::dyn_cast_or_null<clang::FunctionDecl>(d);
    if (!f)
      return;
    auto w = placeOf(sm_, loc);
    if (!w || w->file != main_)
      return;
    unsigned len = clang::Lexer::MeasureTokenLength(sm_.getSpellingLoc(loc), sm_, lo_);
    if (*cursor_ < w->offset || *cursor_ > w->offset + len)
      return;
    u_.target = declUsr(f);
    u_.targetName = f->getDeclName().isIdentifier() ? f->getName().str() : f->getNameAsString();
    u_.refuse = refusal(f, sm_);
  }

  void mention(const clang::Expr *e, const clang::ValueDecl *d, clang::SourceLocation loc) {
    const auto *f = llvm::dyn_cast_or_null<clang::FunctionDecl>(d);
    if (!f || !named(f) || called_.count(e))
      return;
    auto w = placeOf(sm_, loc);
    if (!w)
      w = placeOf(sm_, sm_.getExpansionLoc(loc));
    if (!w)
      return;
    u_.paths[w->file] = w->path;
    u_.addresses.push_back(
        Mention{w->file, w->path, w->offset, sm_.getPresumedLineNumber(sm_.getFileLoc(loc)), declUsr(f), {}});
  }

  void dependent(Mention mn, clang::SourceLocation loc) {
    auto w = placeOf(sm_, loc);
    if (!w)
      return;
    mn.file = w->file;
    mn.path = w->path;
    mn.at = w->offset;
    mn.line = sm_.getPresumedLineNumber(sm_.getFileLoc(loc));
    u_.paths[mn.file] = mn.path;
    u_.dependent.push_back(std::move(mn));
  }

  FnDecl describe(const clang::FunctionDecl *f) {
    FnDecl d;
    d.usr = declUsr(f);
    d.name = f->getName().str();
    d.qualified = f->getQualifiedNameAsString();
    d.cxx = lo_.CPlusPlus;
    d.definition = f->doesThisDeclarationHaveABody();
    d.first = f->getPreviousDecl() == nullptr;
    const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(f);
    d.member = m != nullptr;
    d.isStatic = m && m->isStatic();
    d.isVirtual = m && m->isVirtual();
    d.constMember = m && m->isConst();
    d.variadic = f->isVariadic();
    d.nodiscardAttr = f->hasAttr<clang::WarnUnusedResultAttr>();
    if (const auto *fpt = f->getType()->getAs<clang::FunctionProtoType>())
      d.noexceptSpec = fpt->isNothrow();
    d.uses.resize(f->getNumParams());
    d.usedInMacro.resize(f->getNumParams());
    d.mutated.resize(f->getNumParams());
    d.plainPointer.resize(f->getNumParams());
    d.pointeeMutated.resize(f->getNumParams());
    for (unsigned i = 0; i < f->getNumParams(); ++i) {
      clang::QualType t = f->getParamDecl(i)->getTypeSourceInfo() ? f->getParamDecl(i)->getTypeSourceInfo()->getType()
                                                                  : f->getParamDecl(i)->getType();
      if (const auto *pt = llvm::dyn_cast<clang::PointerType>(t.getTypePtr()); pt && !t.isConstQualified()) {
        clang::QualType to = pt->getPointeeType();
        d.plainPointer[i] = !to.isConstQualified() && !to->isPointerType() && !to->isFunctionType() &&
                            !to->isMemberPointerType() && !to->isArrayType();
      }
    }
    d.ns = nsOf(f->getDeclContext());
    clang::PrintingPolicy policy(lo_);
    d.returnType = f->getReturnType().getAsString(policy);

    auto w = placeOf(sm_, f->getLocation());
    if (!w) {
      d.refuse = "it is declared by a macro";
      auto e = placeOf(sm_, sm_.getExpansionLoc(f->getLocation()));
      if (e) {
        d.file = e->file;
        d.path = e->path;
        d.nameAt = e->offset;
      }
      d.line = sm_.getPresumedLineNumber(sm_.getFileLoc(f->getLocation()));
      return d;
    }
    d.file = w->file;
    d.path = w->path;
    d.nameAt = w->offset;
    d.line = sm_.getPresumedLineNumber(sm_.getFileLoc(f->getLocation()));
    u_.paths[d.file] = d.path;
    llvm::StringRef buf = sm_.getBufferData(sm_.getFileID(sm_.getFileLoc(f->getLocation())));

    clang::FunctionTypeLoc ftl = f->getFunctionTypeLoc();
    if (!ftl) {
      d.refuse = "its type is written through a typedef";
      return d;
    }
    auto lp = placeOf(sm_, ftl.getLParenLoc());
    auto rp = placeOf(sm_, ftl.getRParenLoc());
    if (!lp || !rp || lp->file != d.file || rp->file != d.file) {
      d.refuse = "its parameter list is written in a macro";
      return d;
    }
    d.lparen = lp->offset;
    d.rparen = rp->offset;

    for (const clang::ParmVarDecl *p : f->parameters()) {
      ParamInfo pi;
      auto e = extentOf(sm_, lo_, p->getSourceRange());
      if (!e || e->first.file != d.file) {
        d.refuse = "a parameter is written in a macro";
        return d;
      }
      pi.begin = e->first.offset;
      pi.end = e->second;
      pi.name = p->getName().str();
      if (p->getIdentifier())
        if (auto nw = placeOf(sm_, p->getLocation()))
          pi.nameAt = nw->offset;
      pi.hasDefault = !p->hasUnparsedDefaultArg() && !p->hasUninstantiatedDefaultArg() && p->hasDefaultArg() &&
                      !p->hasInheritedDefaultArg();
      pi.beforeDefault = pi.end;
      if (pi.hasDefault) {
        auto de = extentOf(sm_, lo_, p->getDefaultArgRange());
        if (!de || de->first.file != d.file) {
          d.refuse = "a default argument is written in a macro";
          return d;
        }
        pi.defaultText = buf.substr(de->first.offset, de->second - de->first.offset).str();
        unsigned k = de->first.offset;
        while (k > pi.begin && std::isspace(static_cast<unsigned char>(buf[k - 1])))
          --k;
        if (k > pi.begin && buf[k - 1] == '=')
          --k;
        while (k > pi.begin && std::isspace(static_cast<unsigned char>(buf[k - 1])))
          --k;
        pi.beforeDefault = k;
      }
      if (p->getOriginalType() != p->getType())
        pi.decayed = p->getType().getAsString(policy);
      if (!pi.name.empty() && pi.nameAt >= pi.begin && pi.nameAt + pi.name.size() == pi.beforeDefault)
        pi.type = trim(buf.substr(pi.begin, pi.nameAt - pi.begin));
      else if (pi.name.empty())
        pi.type = trim(buf.substr(pi.begin, pi.beforeDefault - pi.begin));
      else
        pi.type = p->getOriginalType().getAsString(policy);
      d.params.push_back(std::move(pi));
    }
    llvm::StringRef inside = buf.substr(d.lparen + 1, d.rparen - d.lparen - 1);
    if (d.params.empty() && squeeze(inside) == "void") {
      d.voidList = true;
      d.voidBegin = d.lparen + 1 + static_cast<unsigned>(inside.find("void"));
      d.voidEnd = d.voidBegin + 4;
    }
    if (d.variadic) {
      size_t dots = buf.substr(0, d.rparen).rfind("...");
      if (dots != llvm::StringRef::npos && dots > d.lparen)
        d.ellipsis = static_cast<unsigned>(dots);
    }

    if (!llvm::isa<clang::CXXConstructorDecl, clang::CXXDestructorDecl>(f)) {
      if (auto e = extentOf(sm_, lo_, f->getReturnTypeSourceRange()); e && e->first.file == d.file) {
        d.hasReturn = true;
        d.retBegin = e->first.offset;
        d.retEnd = e->second;
        d.returnType = buf.substr(d.retBegin, d.retEnd - d.retBegin).str();
      }
    }

    // `const`, `volatile`, `&` and `&&` after ')', in the file.
    d.qualEnd = d.rparen + 1;
    clang::SourceLocation at = sm_.getFileLoc(ftl.getRParenLoc());
    for (;;) {
      // Raw tokens: keywords come as raw identifiers.
      auto t = clang::Lexer::findNextToken(at, sm_, lo_);
      if (!t)
        break;
      llvm::StringRef word = t->is(clang::tok::raw_identifier) ? t->getRawIdentifier() : "";
      if (word != "const" && word != "volatile" && !t->isOneOf(clang::tok::amp, clang::tok::ampamp))
        break;
      unsigned off = sm_.getFileOffset(t->getLocation());
      if (word == "const") {
        d.constWritten = true;
        d.constBegin = d.qualEnd;
        d.constEnd = off + t->getLength();
      }
      d.qualEnd = off + t->getLength();
      at = t->getLocation();
    }
    if (auto fpt = ftl.getAs<clang::FunctionProtoTypeLoc>()) {
      clang::SourceRange er = fpt.getExceptionSpecRange();
      if (er.isValid()) {
        auto e = extentOf(sm_, lo_, er);
        const auto *ft = f->getType()->getAs<clang::FunctionProtoType>();
        if (e && e->first.file == d.file && squeeze(buf.substr(d.qualEnd, e->first.offset - d.qualEnd)).empty()) {
          d.exception = ft && ft->getExceptionSpecType() == clang::EST_BasicNoexcept ? 1 : 2;
          d.excEnd = e->second;
        } else {
          d.exception = -1; // written where it cannot be changed
        }
      }
    }
    for (const auto *a : f->specific_attrs<clang::WarnUnusedResultAttr>()) {
      if (a->isInherited() || llvm::StringRef(a->getSpelling()) != "nodiscard")
        continue;
      auto e = extentOf(sm_, lo_, a->getRange());
      if (!e || e->first.file != d.file)
        continue;
      unsigned b = e->first.offset, en = e->second;
      while (b > 0 && std::isspace(static_cast<unsigned char>(buf[b - 1])))
        --b;
      while (en < buf.size() && std::isspace(static_cast<unsigned char>(buf[en])))
        ++en;
      if (b >= 2 && buf.substr(b - 2, 2) == "[[" && buf.substr(en, 2) == "]]") {
        en += 2;
        while (en < buf.size() && (buf[en] == ' ' || buf[en] == '\t'))
          ++en;
        d.nodiscardWritten = true;
        d.nodiscardBegin = b - 2;
        d.nodiscardEnd = en;
      }
    }
    if (auto b = placeOf(sm_, f->getBeginLoc()); b && b->file == d.file)
      d.declBegin = b->offset;
    else
      d.declBegin = d.retBegin;

    d.internal = f->getStorageClass() == clang::SC_Static || f->isInAnonymousNamespace();
    if (!m && f->getNumParams() > 0)
      owner(f, d.owner);
    if (m && m->getParent()->getIdentifier()) {
      d.cls = m->getParent()->getName().str();
      d.clsKey = m->getParent()->isStruct() ? "struct" : "class";
      d.nestedClass = m->getParent()->getDeclContext()->isRecord();
    }
    if (auto e = extentOf(sm_, lo_, f->getSourceRange()); e && e->first.file == d.file) {
      unsigned k = e->second;
      while (k < buf.size() && (buf[k] == ' ' || buf[k] == '\t'))
        ++k;
      d.declEnd = k < buf.size() && buf[k] == ';' ? k + 1 : e->second;
    }
    if (d.definition && f->getBody())
      if (auto e = extentOf(sm_, lo_, f->getBody()->getSourceRange()); e && e->first.file == d.file) {
        d.bodyBegin = e->first.offset;
        d.bodyEnd = e->second;
      }
    if (const clang::RawComment *rc = ctx_.getRawCommentForDeclNoCache(f))
      if (auto c = placeOf(sm_, rc->getBeginLoc()); c && c->file == d.file && c->offset < d.declBegin) {
        d.hasComment = true;
        d.commentBegin = c->offset;
      }
    if (m && d.first)
      if (auto b = placeOf(sm_, m->getParent()->getBraceRange().getEnd()); b && b->file == d.file) {
        unsigned k = b->offset + 1;
        while (k < buf.size() && buf[k] != ';' && buf[k] != '\n')
          ++k;
        if (k < buf.size() && buf[k] == ';')
          ++k;
        while (k < buf.size() && buf[k] != '\n')
          ++k;
        d.classEnd = k < buf.size() ? k + 1 : k;
      }

    if (d.definition && f->getBody()) {
      BodyNames names(f, sm_, d.file, &d, d.bindings);
      names.TraverseStmt(f->getBody());
      bool pointers = std::any_of(d.plainPointer.begin(), d.plainPointer.end(), [](bool b) { return b; });
      if (!avoid_.empty() || pointers) {
        clang::ExprMutationAnalyzer mutations(*f->getBody(), ctx_);
        for (unsigned i = 0; i < f->getNumParams(); ++i) {
          if (!avoid_.empty())
            d.mutated[i] = mutations.isMutated(f->getParamDecl(i));
          if (d.plainPointer[i])
            d.pointeeMutated[i] = mutations.isPointeeMutated(f->getParamDecl(i));
        }
      }
    }
    if (d.first && (!avoid_.empty() || m)) {
      // A struct goes before the declaration, or before its outermost class,
      // and before the comment that documents it.
      const clang::Decl *top = f;
      for (const clang::DeclContext *dc = f->getLexicalDeclContext(); dc && dc->isRecord();
           dc = dc->getLexicalParent())
        top = llvm::cast<clang::Decl>(dc);
      clang::SourceLocation tb = top->getBeginLoc();
      if (const clang::RawComment *rc = ctx_.getRawCommentForDeclNoCache(top);
          rc && sm_.isBeforeInTranslationUnit(rc->getBeginLoc(), tb))
        tb = rc->getBeginLoc();
      if (auto b = placeOf(sm_, tb); b && b->file == d.file) {
        unsigned k = b->offset;
        while (k > 0 && buf[k - 1] != '\n')
          --k;
        llvm::StringRef lead = buf.substr(k, b->offset - k);
        bool blank = lead.find_first_not_of(" \t") == llvm::StringRef::npos;
        d.topBegin = blank ? k : b->offset;
        d.indent = blank ? lead.str() : "";
      } else {
        d.topBegin = d.declBegin;
      }
    }
    return d;
  }

  /// The class a free function's first parameter refers to or points to.
  void owner(const clang::FunctionDecl *f, Owner &o) {
    clang::QualType t = f->getParamDecl(0)->getType();
    o.ptr = t->isPointerType();
    if (!o.ptr && !t->isReferenceType())
      return;
    clang::QualType pt = o.ptr ? t->getPointeeType() : t.getNonReferenceType();
    const clang::CXXRecordDecl *rec = pt->getAsCXXRecordDecl();
    if (!rec || !rec->getIdentifier() || rec->isUnion())
      return;
    o.cls = rec->getName().str();
    o.isConst = pt.isConstQualified();
    o.ns = nsOf(rec->getDeclContext());
    const clang::CXXRecordDecl *def = rec->getDefinition();
    if (!def) {
      o.refuse = "its definition is not in the project";
      return;
    }
    o.key = def->isStruct() ? "struct" : "class";
    if (sm_.isInSystemHeader(def->getLocation()) || def->getDescribedClassTemplate() ||
        llvm::isa<clang::ClassTemplateSpecializationDecl>(def)) {
      o.refuse = "it is a template or a class of the toolchain";
      return;
    }
    if (def->getDeclContext()->isRecord()) {
      o.refuse = "it is a nested class";
      return;
    }
    o.hasName = !def->lookup(f->getDeclName()).empty();
    clang::AccessSpecifier a = def->isClass() ? clang::AS_private : clang::AS_public;
    for (const clang::Decl *x : def->decls())
      if (const auto *as = llvm::dyn_cast<clang::AccessSpecDecl>(x))
        a = as->getAccess();
    o.publicAtEnd = a == clang::AS_public;
    auto close = placeOf(sm_, def->getBraceRange().getEnd());
    auto begin = placeOf(sm_, def->getBeginLoc());
    if (!close || !begin || close->file != begin->file) {
      o.refuse = "its definition is written in a macro";
      return;
    }
    llvm::StringRef buf = sm_.getBufferData(sm_.getFileID(sm_.getFileLoc(def->getBraceRange().getEnd())));
    unsigned ls = close->offset, cb = begin->offset;
    while (ls > 0 && buf[ls - 1] != '\n')
      --ls;
    while (cb > 0 && buf[cb - 1] != '\n')
      --cb;
    o.indent = buf.substr(cb, begin->offset - cb).str();
    if (o.indent.find_first_not_of(" \t") != std::string::npos)
      o.indent.clear();
    o.ownLine = buf.substr(ls, close->offset - ls).find_first_not_of(" \t") == llvm::StringRef::npos;
    o.close = o.ownLine ? ls : close->offset;
    o.file = close->file;
    o.path = close->path;
    u_.paths[o.file] = o.path;
  }

  clang::ASTContext &ctx_;
  const clang::SourceManager &sm_;
  const clang::LangOptions &lo_;
  Unit &u_;
  std::string name_, avoid_, main_;
  std::optional<unsigned> cursor_;
  std::set<const clang::Expr *> called_;
  std::vector<const clang::DeclContext *> contexts_;
};

class Skipped : public clang::PPCallbacks {
public:
  Skipped(Unit &u, const clang::SourceManager &sm) : u_(u), sm_(sm) {}
  void SourceRangeSkipped(clang::SourceRange range, clang::SourceLocation) override {
    if (sm_.isInSystemHeader(range.getBegin()))
      return;
    auto b = placeOf(sm_, range.getBegin());
    auto e = placeOf(sm_, range.getEnd());
    if (b && e && b->file == e->file) {
      u_.skipped[b->file].push_back({b->offset, e->offset});
      u_.paths[b->file] = b->path;
    }
  }

private:
  Unit &u_;
  const clang::SourceManager &sm_;
};

class Collect : public clang::ASTConsumer {
public:
  Collect(clang::CompilerInstance &ci, Unit &u, std::string name, std::string avoid, std::optional<unsigned> cursor)
      : u_(u), name_(std::move(name)), avoid_(std::move(avoid)), cursor_(cursor) {
    ci.getPreprocessor().addPPCallbacks(std::make_unique<Skipped>(u, ci.getSourceManager()));
  }
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    u_.cxx = ctx.getLangOpts().CPlusPlus;
    Visitor v(ctx, u_, name_, avoid_, cursor_);
    v.TraverseDecl(ctx.getTranslationUnitDecl());
  }

private:
  Unit &u_;
  std::string name_, avoid_;
  std::optional<unsigned> cursor_;
};

using Places = std::set<std::pair<std::string, unsigned>>; // file key, offset

/// After the change, found by where their names now are (USRs change with
/// the parameter types): the bindings in the bodies of the hierarchy's
/// definitions (file key → offset → key), and for every call of the name
/// whether it still calls a function of the hierarchy.
struct Rebound {
  std::map<std::string, std::map<unsigned, std::string>> bindings;
  std::map<std::pair<std::string, unsigned>, bool> calls;
};

class Rebind : public clang::ASTConsumer {
public:
  Rebind(const Places &decls, const std::string &name, Rebound &out) : decls_(decls), name_(name), out_(out) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct V : clang::RecursiveASTVisitor<V> {
      const Places &decls;
      const std::string &name;
      Rebound &out;
      const clang::SourceManager &sm;
      bool ours(const clang::FunctionDecl *f) {
        for (const clang::FunctionDecl *r : f->redecls())
          if (auto w = placeOf(sm, r->getLocation()); w && decls.count({w->file, w->offset}))
            return true;
        return false;
      }
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        if (!f->doesThisDeclarationHaveABody() || !f->getBody())
          return true;
        auto w = placeOf(sm, f->getLocation());
        if (!w || !decls.count({w->file, w->offset}))
          return true;
        BodyNames names(f, sm, w->file, nullptr, out.bindings[w->file]);
        names.TraverseStmt(f->getBody());
        return true;
      }
      bool VisitCallExpr(clang::CallExpr *c) {
        const clang::Expr *callee = c->getCallee()->IgnoreParenImpCasts();
        clang::SourceLocation at;
        const clang::FunctionDecl *f = nullptr;
        if (const auto *r = llvm::dyn_cast<clang::DeclRefExpr>(callee)) {
          at = r->getLocation();
          f = llvm::dyn_cast<clang::FunctionDecl>(r->getDecl());
        } else if (const auto *m = llvm::dyn_cast<clang::MemberExpr>(callee)) {
          at = m->getMemberLoc();
          f = llvm::dyn_cast<clang::FunctionDecl>(m->getMemberDecl());
        }
        if (!f || !f->getDeclName().isIdentifier() || f->getName() != name)
          return true;
        if (auto w = placeOf(sm, at))
          out.calls[{w->file, w->offset}] = ours(f);
        return true;
      }
    } v{{}, decls_, name_, out_, ctx.getSourceManager()};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
  }

private:
  const Places &decls_;
  const std::string &name_;
  Rebound &out_;
};

// ---------------------------------------------------------------------------
// Parsing

struct Setup {
  std::vector<Overlay> overlays;
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  std::vector<Task> tasks;
  std::string file;
  unsigned offset = 0;
  std::vector<std::string> files; // the cursor's file first
  std::string avoid;              // a parameter object's struct name
};

llvm::Expected<Setup> setup(Engine &engine, const json::Object &params) {
  Setup s;
  s.file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  if (s.file.empty() || !offset)
    return llvm::createStringError("signature/* needs file and offset");
  s.offset = static_cast<unsigned>(*offset);
  s.overlays = parseOverlays(params);
  if (const json::Object *po = params.getObject("parameterObject"))
    s.avoid = trim(po->getString("type").value_or(""));
  auto tasks = tasksFor(engine, params, s.fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return llvm::createStringError("no configuration to parse in");
  s.tasks = std::move(*tasks);
  s.files.push_back(s.file);
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString())
        if (std::none_of(s.files.begin(), s.files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*f); }))
          s.files.push_back(f->str());
  return s;
}

/// Every candidate in every configuration, CPU cores / 2 at a time.
std::vector<Unit> collect(const Setup &s, const std::vector<Overlay> &overlays, const std::string &name,
                          const std::atomic<bool> &cancelled) {
  std::vector<Unit> units(s.tasks.size() * s.files.size());
  parallel(
      units.size(),
      [&](size_t k) {
        const Task &t = s.tasks[k / s.files.size()];
        const std::string &f = s.files[k % s.files.size()];
        Unit &u = units[k];
        u.config = t.config;
        u.file = f;
        u.errors = run(t, f, overlays, [&](clang::CompilerInstance &ci) {
          return std::make_unique<Collect>(ci, u, name, s.avoid, std::nullopt);
        });
      },
      cancelled);
  return units;
}

/// The function at the cursor, then everything the candidates say about
/// functions of its name, and its hierarchy.
struct Found {
  std::string usr, name;
  bool cxx = true;
  std::vector<Unit> units;
  std::set<std::string> component;
  std::vector<const FnDecl *> decls; // of the component, once each
  std::vector<const CallSite *> calls;
  const FnDecl *reference = nullptr; // the target's definition, else its first declaration
};

llvm::Expected<Found> find(const Setup &s, const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  Found r;
  Unit at;
  run(s.tasks.front(), s.file, s.overlays, [&](clang::CompilerInstance &ci) {
    return std::make_unique<Collect>(ci, at, "", "", s.offset);
  });
  if (cancelled)
    return fail("cancelled");
  if (at.target.empty())
    return fail("Place the cursor on the name of a function (a declaration, a definition or a call) to change its "
                "signature.");
  if (!at.refuse.empty())
    return fail("Cannot change the signature of '" + at.targetName + "': " + at.refuse + ".");
  r.usr = at.target;
  r.name = at.targetName;
  r.units = collect(s, s.overlays, r.name, cancelled);
  if (cancelled)
    return fail("cancelled");

  // The hierarchy: the component of the target over override edges.
  std::map<std::string, std::set<std::string>> adj;
  for (const Unit &u : r.units)
    for (const auto &[a, b] : u.edges) {
      adj[a].insert(b);
      adj[b].insert(a);
    }
  std::vector<std::string> todo{r.usr};
  r.component.insert(r.usr);
  while (!todo.empty()) {
    std::string x = todo.back();
    todo.pop_back();
    for (const std::string &y : adj[x])
      if (r.component.insert(y).second)
        todo.push_back(y);
  }
  std::set<std::pair<std::string, unsigned>> seen;
  std::set<std::string> declared;
  for (const Unit &u : r.units) {
    if (!u.cxx)
      r.cxx = false;
    for (const FnDecl &d : u.decls)
      if (r.component.count(d.usr) && seen.insert({d.file, d.nameAt}).second) {
        r.decls.push_back(&d);
        declared.insert(d.usr);
      }
  }
  for (const std::string &u : r.component)
    if (!declared.count(u))
      return fail("Cannot change the signature of '" + r.name +
                  "': it overrides or is overridden by a function declared outside the project.");
  seen.clear();
  for (const Unit &u : r.units)
    for (const CallSite &c : u.calls)
      if (r.component.count(c.usr) && seen.insert({c.file, c.at}).second)
        r.calls.push_back(&c);
  // The reference: the definition, whose names the body uses (a header may
  // leave them out), else the first declaration. Defaults are collected
  // from every declaration.
  for (const FnDecl *d : r.decls)
    if (d->usr == r.usr && (!r.reference || (d->definition && !r.reference->definition) ||
                            (!r.reference->definition && !d->definition && d->first && !r.reference->first)))
      r.reference = d;
  if (!r.reference)
    return fail("No declaration of '" + r.name + "' was found.");
  return r;
}

// ---------------------------------------------------------------------------
// The new signature

struct NewParam {
  std::optional<unsigned> from;
  std::string name, type, def;
  bool hasDef = false;
  std::string valueKind = "default", valueText;
  bool object = false; // the parameter object
};

struct Change {
  unsigned offset, length;
  std::string text;
  int nameIn = -1; // where the function's name is in `text`, for an inserted declaration
};

/// Where `C::` starts right before `at` (spaces allowed), if it is there.
std::optional<unsigned> qualifierBefore(const std::string &text, unsigned at, const std::string &cls) {
  auto space = [](char c) { return std::isspace(static_cast<unsigned char>(c)) != 0; };
  unsigned k = at;
  while (k > 0 && space(text[k - 1]))
    --k;
  if (k < 2 || text.compare(k - 2, 2, "::") != 0)
    return std::nullopt;
  k -= 2;
  while (k > 0 && space(text[k - 1]))
    --k;
  unsigned e = k;
  while (k > 0 && (std::isalnum(static_cast<unsigned char>(text[k - 1])) || text[k - 1] == '_'))
    --k;
  if (cls.empty() || e - k != cls.size() || text.compare(k, e - k, cls) != 0)
    return std::nullopt;
  return k;
}

/// Where a callee's qualifier (`a::b::`, `::`) starts before `at`.
unsigned qualifiedStart(const std::string &text, unsigned at) {
  auto space = [](char c) { return std::isspace(static_cast<unsigned char>(c)) != 0; };
  auto ident = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
  unsigned start = at;
  for (;;) {
    unsigned k = start;
    while (k > 0 && space(text[k - 1]))
      --k;
    if (k < 2 || text.compare(k - 2, 2, "::") != 0)
      return start;
    k -= 2;
    while (k > 0 && space(text[k - 1]))
      --k;
    while (k > 0 && ident(text[k - 1]))
      --k;
    start = k;
  }
}

/// An expression that can stand before `.` or `->` as written.
bool postfixAsWritten(llvm::StringRef e) {
  if (e.empty() || !(std::isalpha(static_cast<unsigned char>(e[0])) || e[0] == '_' || e[0] == ':'))
    return false;
  int depth = 0;
  for (size_t i = 0; i < e.size(); ++i) {
    char c = e[i];
    if (c == '(' || c == '[')
      ++depth;
    else if (c == ')' || c == ']')
      --depth;
    else if (depth == 0 && !(std::isalnum(static_cast<unsigned char>(c)) || c == '_' || c == '.' || c == ':' ||
                             (c == '-' && i + 1 < e.size() && e[i + 1] == '>') || (c == '>' && i > 0 && e[i - 1] == '-')))
      return false;
  }
  return depth == 0;
}

/// [b, e) of whole lines, with the blank line before it when a blank line
/// (or the end) follows: no two blank lines are left in a row.
unsigned withBlankBefore(const std::string &text, unsigned b, unsigned e) {
  bool blankBefore = b >= 2 && text[b - 1] == '\n' && text[b - 2] == '\n';
  bool blankAfter = e >= text.size() || text[e] == '\n';
  return blankBefore && blankAfter ? b - 1 : b;
}

std::string useText(const ThisUse &u, const std::string &self) {
  if (!u.self)
    return u.text;
  if (u.text == "self.")
    return self + ".";
  if (u.text == "&self")
    return "&" + self;
  return self;
}

/// The uses of `this` once, in order.
std::vector<ThisUse> sortedUses(std::vector<ThisUse> uses) {
  std::sort(uses.begin(), uses.end(), [](const ThisUse &a, const ThisUse &b) {
    return a.begin != b.begin ? a.begin < b.begin : a.end < b.end;
  });
  uses.erase(std::unique(uses.begin(), uses.end(),
                         [](const ThisUse &a, const ThisUse &b) {
                           return a.begin == b.begin && a.end == b.end && a.text == b.text;
                         }),
             uses.end());
  return uses;
}

/// text[b, e) with the uses of `this` in it rewritten.
std::string rewritten(const std::string &text, unsigned b, unsigned e, const std::vector<ThisUse> &uses,
                      const std::string &self) {
  std::string out;
  unsigned at = b;
  for (const ThisUse &u : uses) {
    if (u.begin < at || u.end > e)
      continue;
    out.append(text, at, u.begin - at);
    out += useText(u, self);
    at = u.end;
  }
  out.append(text, at, e - at);
  return out;
}

/// `type` with `name` in its place: `int x`, `char *s`, `int (*cb)(int)`,
/// `int a[3]`.
std::string compose(const std::string &type, const std::string &name) {
  if (name.empty())
    return type;
  for (const char *hole : {"(*)", "(&)"}) {
    size_t at = type.find(hole);
    if (at != std::string::npos)
      return type.substr(0, at + 2) + name + type.substr(at + 2);
  }
  size_t br = type.find('[');
  if (br != std::string::npos)
    return llvm::StringRef(type).substr(0, br).rtrim().str() + " " + name + type.substr(br);
  if (!type.empty() && (type.back() == '*' || type.back() == '&')) {
    size_t run = type.find_last_not_of("*&");
    bool spaced = run != std::string::npos && std::isspace(static_cast<unsigned char>(type[run]));
    return spaced ? type + name : type + " " + name;
  }
  return type + " " + name;
}

std::string joined(const std::vector<std::string> &v) {
  std::string out;
  for (const std::string &s : v)
    out += (out.empty() ? "" : ", ") + s;
  return out;
}

/// Edits that turn a comma-separated list of slots into `texts`, keeping
/// the text between the slots that stay. `at`: where an empty list starts.
void listEdits(std::vector<Change> &out, const std::vector<std::pair<unsigned, unsigned>> &slots,
               const std::vector<std::string> &olds, const std::vector<std::string> &texts, unsigned at) {
  size_t n = slots.size(), m = texts.size();
  for (size_t k = 0; k < std::min(n, m); ++k)
    if (texts[k] != olds[k])
      out.push_back({slots[k].first, slots[k].second - slots[k].first, texts[k]});
  if (m > n) {
    std::vector<std::string> rest(texts.begin() + static_cast<long>(n), texts.end());
    if (n > 0)
      out.push_back({slots[n - 1].second, 0, ", " + joined(rest)});
    else
      out.push_back({at, 0, joined(rest)});
  } else if (m < n) {
    unsigned b = m > 0 ? slots[m - 1].second : slots[0].first;
    out.push_back({b, slots[n - 1].second - b, ""});
  }
}

std::string where(const std::string &path, unsigned line) {
  return llvm::sys::path::filename(path).str() + ":" + std::to_string(line);
}

} // namespace

// ---------------------------------------------------------------------------

llvm::Expected<json::Value> describeSignature(Engine &engine, const json::Object &params,
                                              const std::atomic<bool> &cancelled) {
  auto s = setup(engine, params);
  if (!s)
    return s.takeError();
  auto f = find(*s, cancelled);
  if (!f)
    return f.takeError();
  const FnDecl &r = *f->reference;
  json::Array ps, fns;
  for (size_t i = 0; i < r.params.size(); ++i) {
    // The default where it is written: on any declaration of the target.
    std::string def;
    for (const FnDecl *d : f->decls)
      if (d->usr == r.usr && i < d->params.size() && d->params[i].hasDefault)
        def = d->params[i].defaultText;
    // `const T *` when no definition in the hierarchy writes through it
    // (and there is one): ADR-025.
    bool defined = false, constable = i < r.plainPointer.size() && r.plainPointer[i];
    for (const FnDecl *d : f->decls) {
      if (i >= d->plainPointer.size() || !d->plainPointer[i])
        constable = false;
      else if (d->definition) {
        defined = true;
        if (d->pointeeMutated[i])
          constable = false;
      }
    }
    json::Value constPointer = nullptr;
    if (constable && defined)
      constPointer = "const " + r.params[i].type;
    ps.push_back(json::Object{{"name", r.params[i].name},
                              {"type", r.params[i].type},
                              {"default", def},
                              {"constPointer", std::move(constPointer)}});
  }
  std::set<std::string> listed;
  for (const FnDecl *d : f->decls)
    if (listed.insert(d->usr).second)
      fns.push_back(json::Object{{"name", d->qualified}, {"path", d->path}, {"line", static_cast<int64_t>(d->line)}});
  bool isVirtual = std::any_of(f->decls.begin(), f->decls.end(), [](const FnDecl *d) { return d->isVirtual; });
  return json::Object{
      {"name", r.name},
      {"qualifiedName", r.qualified},
      {"language", f->cxx ? "c++" : "c"},
      {"returnType", r.returnType},
      {"parameters", std::move(ps)},
      {"variadic", r.variadic},
      {"member", r.member && !r.isStatic},
      {"static", r.isStatic},
      {"const", r.constMember},
      {"noexcept", r.noexceptSpec},
      {"nodiscard", r.nodiscardAttr},
      {"virtual", isVirtual},
      {"functions", std::move(fns)},
      {"calls", static_cast<int64_t>(f->calls.size())},
  };
}

llvm::Expected<json::Value> planSignature(Engine &engine, const json::Object &params,
                                          const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto s = setup(engine, params);
  if (!s)
    return s.takeError();
  auto found = find(*s, cancelled);
  if (!found)
    return found.takeError();
  Found &f = *found;
  const FnDecl &R = *f.reference;
  const size_t n = R.params.size();
  json::Array notes;
  // Member to free function (ADR-024): `self` first, unless it is static.
  const bool toFree = params.getBoolean("toFree").value_or(false);
  // Free to member function (ADR-024): the first parameter becomes `this`.
  const bool toMember = params.getBoolean("toMember").value_or(false);
  const Owner &O = R.owner;
  const std::string self = trim(params.getString("self").value_or("self"));

  // The target's defaults, and every function's own (where written).
  std::map<std::string, std::vector<std::optional<std::string>>> defaults; // usr → per parameter
  std::map<std::string, std::set<std::pair<std::string, unsigned>>> homes; // usr → declarations with defaults
  for (const FnDecl *d : f.decls) {
    auto &v = defaults[d->usr];
    v.resize(std::max(v.size(), d->params.size()));
    for (size_t i = 0; i < d->params.size(); ++i)
      if (d->params[i].hasDefault) {
        v[i] = d->params[i].defaultText;
        homes[d->usr].insert({d->file, d->nameAt});
      }
  }
  for (const auto &[usr, h] : homes)
    if (h.size() > 1)
      return fail("The default arguments of '" + f.name +
                  "' are spread over several declarations; put them on one first.");
  auto isHome = [&](const FnDecl &d) {
    auto h = homes.find(d.usr);
    return h != homes.end() ? h->second.count({d.file, d.nameAt}) > 0 : d.first;
  };
  auto oldDefault = [&](const std::string &usr, size_t i) -> std::optional<std::string> {
    auto it = defaults.find(usr);
    return it != defaults.end() && i < it->second.size() ? it->second[i] : std::nullopt;
  };

  // The new signature: as given, or the old one with a parameter object in
  // place of the chosen parameters (ADR-023).
  std::vector<NewParam> np;
  struct Object {
    std::string type, name, ns, indent;
    std::vector<unsigned> members;
    bool byValue = false;
    const FnDecl *home = nullptr; // the struct goes before it
  } obj;
  const json::Object *po = params.getObject("parameterObject");
  const json::Array *list = params.getArray("parameters");
  if (po) {
    obj.type = trim(po->getString("type").value_or(""));
    obj.name = trim(po->getString("name").value_or(""));
    if (!isIdent(obj.type))
      return fail("'" + obj.type + "' is not a name for the struct.");
    if (!isIdent(obj.name))
      return fail("'" + obj.name + "' is not a parameter name.");
    std::set<unsigned> in;
    if (const json::Array *ms = po->getArray("members"))
      for (const json::Value &v : *ms) {
        auto i = v.getAsInteger();
        if (!i || *i < 0 || static_cast<size_t>(*i) >= n || !in.insert(static_cast<unsigned>(*i)).second)
          return fail("a member index is out of range or given twice");
      }
    if (in.empty())
      return fail("Choose the parameters that go into the struct.");
    obj.members.assign(in.begin(), in.end());
    bool allDefaults = f.cxx;
    for (unsigned i : obj.members) {
      if (R.params[i].name.empty())
        return fail("Parameter " + std::to_string(i + 1) + " of '" + f.name + "' has no name; name it first.");
      if (!oldDefault(R.usr, i))
        allDefaults = false;
    }
    for (unsigned i = 0; i < n; ++i) {
      if (in.count(i)) {
        if (i == obj.members.front()) {
          NewParam p;
          p.name = obj.name;
          p.object = true;
          p.hasDef = allDefaults;
          p.def = "{}";
          np.push_back(std::move(p));
        }
        continue;
      }
      if (R.params[i].name == obj.name)
        return fail("'" + f.name + "' already has a parameter named '" + obj.name + "'.");
      NewParam p;
      p.from = i;
      p.name = R.params[i].name;
      p.type = R.params[i].type;
      if (auto d = oldDefault(R.usr, i)) {
        p.def = *d;
        p.hasDef = true;
      }
      np.push_back(std::move(p));
    }
    // Passed by const reference, unless a body changes a member (or in C).
    obj.byValue = !f.cxx;
    for (const FnDecl *d : f.decls)
      for (unsigned i : obj.members)
        if (i < d->mutated.size() && d->mutated[i])
          obj.byValue = true;
    // The struct goes before the first declaration of the hierarchy's root.
    std::string root = R.usr;
    for (size_t guard = 0; guard < f.component.size(); ++guard) {
      std::string up;
      for (const Unit &u : f.units)
        for (const auto &[a, b] : u.edges)
          if (a == root && f.component.count(b))
            up = b;
      if (up.empty())
        break;
      root = up;
    }
    for (const FnDecl *d : f.decls)
      if (d->usr == root && d->first && !obj.home)
        obj.home = d;
    if (!obj.home)
      obj.home = &R;
    obj.ns = obj.home->ns;
    obj.indent = obj.home->indent;
  } else if (toFree) {
    if (!R.member || R.cls.empty())
      return fail("'" + f.name + "' is not a member function of a named class.");
    if (R.nestedClass)
      return fail("'" + f.name + "' is a member of a nested class: converting it is not offered.");
    if (std::any_of(f.decls.begin(), f.decls.end(), [](const FnDecl *d) { return d->isVirtual; }) ||
        f.component.size() > 1)
      return fail("'" + f.name + "' is virtual: a call through the base class cannot reach a free function.");
    if (!isIdent(self))
      return fail("'" + self + "' is not a parameter name.");
    if (!R.isStatic) {
      for (const ParamInfo &p : R.params)
        if (p.name == self)
          return fail("'" + f.name + "' already has a parameter named '" + self + "'.");
      NewParam p;
      p.name = self;
      p.type = R.constMember ? "const " + R.cls + " &" : R.cls + " &";
      p.valueKind = "self";
      np.push_back(std::move(p));
    }
    for (unsigned i = 0; i < n; ++i) {
      NewParam p;
      p.from = i;
      p.name = R.params[i].name;
      p.type = R.params[i].type;
      if (auto d = oldDefault(R.usr, i)) {
        p.def = *d;
        p.hasDef = true;
      }
      np.push_back(std::move(p));
    }
  } else if (toMember) {
    if (R.member)
      return fail("'" + f.name + "' is a member function already.");
    if (O.cls.empty())
      return fail("The first parameter of '" + f.name + "' is not a class by reference or pointer.");
    if (!O.refuse.empty())
      return fail("Cannot make '" + f.name + "' a member of '" + O.cls + "': " + O.refuse + ".");
    if (O.hasName)
      return fail("'" + O.cls + "' has a member named '" + f.name + "' already.");
    if (std::any_of(f.decls.begin(), f.decls.end(), [](const FnDecl *d) { return d->internal; }))
      return fail("'" + f.name + "' is static or in an anonymous namespace; a member function cannot be. Remove that first.");
    if (!f.cxx)
      return fail("C has no member functions.");
    for (unsigned i = 1; i < n; ++i) {
      NewParam p;
      p.from = i;
      p.name = R.params[i].name;
      p.type = R.params[i].type;
      if (auto d = oldDefault(R.usr, i)) {
        p.def = *d;
        p.hasDef = true;
      }
      np.push_back(std::move(p));
    }
  } else if (!list) {
    return fail("signature/plan needs parameters");
  }
  const json::Array none;
  std::set<unsigned> used;
  std::set<std::string> names;
  for (const json::Value &v : po || toFree || toMember ? none : *list) {
    const json::Object *o = v.getAsObject();
    if (!o)
      return fail("a parameter must be an object");
    NewParam p;
    if (auto from = o->getInteger("from")) {
      if (*from < 0 || static_cast<size_t>(*from) >= n || !used.insert(static_cast<unsigned>(*from)).second)
        return fail("parameter index " + std::to_string(*from) + " is out of range or used twice");
      p.from = static_cast<unsigned>(*from);
    }
    p.name = trim(o->getString("name").value_or(""));
    p.type = trim(o->getString("type").value_or(""));
    if (auto d = o->getString("default"); d && !d->trim().empty()) {
      p.def = d->trim().str();
      p.hasDef = true;
    }
    if (const json::Object *val = o->getObject("value")) {
      p.valueKind = val->getString("kind").value_or("default").str();
      p.valueText = trim(val->getString("text").value_or(""));
    }
    bool unnamedOld = p.from && R.params[*p.from].name.empty() && p.name.empty();
    if (!unnamedOld && !isIdent(p.name))
      return fail("'" + p.name + "' is not a parameter name.");
    if (!p.name.empty() && !names.insert(p.name).second)
      return fail("Two parameters are named '" + p.name + "'.");
    if (p.type.empty())
      return fail("Give the type of '" + p.name + "'.");
    if (p.hasDef && !f.cxx)
      return fail("C has no default arguments ('" + p.name + "').");
    if (!p.from) {
      if (p.valueKind == "default" && !p.hasDef)
        return fail("'" + p.name + "' is new: give it a default, or a value for the calls.");
      if (p.valueKind == "literal" && p.valueText.empty())
        return fail("Give the value of '" + p.name + "' at the calls.");
      if (p.valueKind != "default" && p.valueKind != "literal" && p.valueKind != "todo")
        return fail("Unknown value kind '" + p.valueKind + "'.");
    }
    np.push_back(std::move(p));
  }
  for (size_t j = 1; j < np.size(); ++j)
    if (np[j - 1].hasDef && !np[j].hasDef)
      return fail("'" + np[j].name + "' needs a default: it follows '" + np[j - 1].name + "', which has one.");
  const size_t m = np.size();

  std::optional<std::string> newReturn;
  if (auto rt = params.getString("returnType"); rt && squeeze(*rt) != squeeze(R.returnType)) {
    if (rt->trim().empty())
      return fail("Give the return type.");
    newReturn = rt->trim().str();
  }
  std::optional<bool> newConst, newNoexcept, newNodiscard;
  if (auto c = params.getBoolean("const"); c && *c != R.constMember) {
    if (!R.member || R.isStatic)
      return fail("Only a member function that is not static can be const.");
    newConst = *c;
  }
  if (auto c = params.getBoolean("noexcept"); c && *c != R.noexceptSpec) {
    if (!f.cxx)
      return fail("C has no noexcept.");
    newNoexcept = *c;
  }
  if (auto c = params.getBoolean("nodiscard"); c && *c != R.nodiscardAttr)
    newNodiscard = *c;
  // Make static (ADR-024): a member function that does not use `this`.
  bool newStatic = false;
  if (auto c = params.getBoolean("static"); c && *c != R.isStatic) {
    if (!*c)
      return fail("Only making a member function static is offered, not the reverse.");
    if (!R.member)
      return fail("'" + f.name + "' is not a member function.");
    if (std::any_of(f.decls.begin(), f.decls.end(), [](const FnDecl *d) { return d->isVirtual; }) ||
        f.component.size() > 1)
      return fail("'" + f.name + "' is virtual: a static member function cannot be.");
    if (newConst && *newConst)
      return fail("A static member function cannot be const.");
    newConst.reset();
    newStatic = true;
  }

  std::vector<int> newIndex(n, -1);
  std::vector<bool> retyped(n), renamed(n);
  bool reordered = m != n;
  for (size_t j = 0; j < m; ++j) {
    if (!np[j].from) {
      reordered = true;
      if (np[j].object)
        for (unsigned i : obj.members)
          newIndex[i] = static_cast<int>(j); // its uses become `obj.member`
      continue;
    }
    unsigned i = *np[j].from;
    newIndex[i] = static_cast<int>(j);
    retyped[i] = squeeze(np[j].type) != squeeze(R.params[i].type);
    renamed[i] = np[j].name != R.params[i].name;
    if (i != j)
      reordered = true;
  }
  bool typeChanges = reordered || newReturn || newConst || newNoexcept || newStatic || toFree || toMember ||
                     std::any_of(retyped.begin(), retyped.end(), [](bool b) { return b; });
  bool defaultsChange = false;
  for (size_t j = 0; j < m; ++j)
    if (np[j].from && oldDefault(R.usr, *np[j].from) != (np[j].hasDef ? std::optional(np[j].def) : std::nullopt))
      defaultsChange = true;
  bool anything = typeChanges || defaultsChange || newNodiscard || newStatic || toFree || toMember ||
                  std::any_of(renamed.begin(), renamed.end(), [](bool b) { return b; });
  if (!anything)
    return fail("The signature is unchanged.");
  auto newDefault = [&](const std::string &usr, size_t j) -> std::optional<std::string> {
    const NewParam &p = np[j];
    if (p.from) {
      bool unchanged = oldDefault(R.usr, *p.from) == (p.hasDef ? std::optional(p.def) : std::nullopt);
      if (unchanged)
        return oldDefault(usr, *p.from);
    }
    return p.hasDef ? std::optional(p.def) : std::nullopt;
  };

  // Edits, file by file.
  std::map<std::string, std::vector<Change>> changes;
  std::map<std::string, std::string> paths;
  std::set<std::string> blocked;
  auto blocker = [&](const std::string &code, const std::string &msg, const std::string &path) {
    if (blocked.insert(msg).second)
      notes.push_back(note(code, "blocker", msg, path));
  };
  auto warning = [&](const std::string &code, const std::string &msg, const std::string &path) {
    if (blocked.insert(msg).second)
      notes.push_back(note(code, "warning", msg, path));
  };
  std::map<std::string, std::string> texts;
  auto textOf = [&](const std::string &key, const std::string &path) -> const std::string & {
    auto it = texts.find(key);
    if (it == texts.end())
      it = texts.emplace(key, fileText(s->overlays, path)).first;
    return it->second;
  };
  // The struct's name as written in namespace `from`.
  auto structRef = [&](const std::string &from) {
    if (!f.cxx)
      return "struct " + obj.type;
    if (obj.ns.empty() || from == obj.ns || llvm::StringRef(from).starts_with(obj.ns + "::"))
      return obj.type;
    return obj.ns + "::" + obj.type;
  };

  if (po) {
    // The struct: the members typed as declared where it goes, named as in
    // the definition, with the defaults as member initializers.
    const FnDecl &h = *obj.home;
    paths[h.file] = h.path;
    if (h.params.size() == n) {
      std::string text = obj.indent + "struct " + obj.type + " {\n";
      for (unsigned i : obj.members) {
        const ParamInfo &p = h.params[i];
        std::string type = p.decayed.empty() ? p.type : p.decayed;
        auto def = f.cxx ? oldDefault(R.usr, i) : std::nullopt;
        text += obj.indent + "  " + compose(type, R.params[i].name) + (def ? " = " + *def : "") + ";\n";
      }
      text += obj.indent + "};\n\n";
      changes[h.file].push_back({h.topBegin, 0, text});
    }
    for (const Unit &u : f.units)
      for (const Taken &t : u.taken) {
        bool related = obj.ns.empty() || t.member || t.ns.empty() || t.ns == obj.ns ||
                       llvm::StringRef(obj.ns).starts_with(t.ns + "::") ||
                       llvm::StringRef(t.ns).starts_with(obj.ns + "::");
        if (related)
          blocker("clash",
                  "A declaration named '" + obj.type + "' already exists (" + where(t.path, t.line) +
                      "); choose another name for the struct.",
                  t.path);
      }
  }

  // Member to free function: the declaration in the class moves after it,
  // a definition outside loses `C::`; bodies read the members from `self`.
  std::set<std::pair<std::string, unsigned>> moved;                 // definitions moved out of the class
  std::vector<std::tuple<std::string, unsigned, unsigned>> movedBodies; // file, body
  const std::string selfDecl = !toFree || R.isStatic ? "" : compose(np[0].type, self);
  auto memberToFree = [&](const FnDecl &d, const std::string &text, std::vector<Change> &out) {
    if (d.definition) {
      if (d.thisInMacro)
        blocker("macro",
                "The body of '" + d.qualified + "' (" + where(d.path, d.line) +
                    ") uses a member through a macro; change it by hand.",
                d.path);
      std::set<std::string> seen;
      for (const auto &[name, line] : d.nonPublic)
        if (seen.insert(name).second)
          blocker("private",
                  "The body of '" + d.qualified + "' uses '" + name + "' (" + where(d.path, line) +
                      "), which is not public: a free function cannot. Make it public first.",
                  d.path);
    }
    std::vector<ThisUse> uses = sortedUses(d.thisUses);
    if (!d.first) {
      // The definition outside the class.
      auto q = qualifierBefore(text, d.nameAt, d.cls);
      if (!q) {
        blocker("macro",
                "The definition of '" + d.qualified + "' at " + where(d.path, d.line) + " is not written as " +
                    d.cls + "::" + d.name + "; change it by hand.",
                d.path);
        return;
      }
      out.push_back({*q, d.nameAt - *q, ""});
      if (!selfDecl.empty()) {
        if (d.voidList)
          out.push_back({d.voidBegin, d.voidEnd - d.voidBegin, selfDecl});
        else
          out.push_back({d.lparen + 1, 0, selfDecl + (d.params.empty() && !d.variadic ? "" : ", ")});
      }
      if (d.qualEnd > d.rparen + 1)
        out.push_back({d.rparen + 1, d.qualEnd - d.rparen - 1, ""});
      for (const ThisUse &u : uses)
        out.push_back({u.begin, u.end - u.begin, useText(u, self)});
      return;
    }
    // The declaration in the class: after the class, without it.
    if (!d.classEnd || !d.hasReturn || !d.declEnd) {
      blocker("macro",
              "The declaration of '" + d.qualified + "' at " + where(d.path, d.line) +
                  " cannot be moved out of its class as written; change it by hand.",
              d.path);
      return;
    }
    unsigned from = d.hasComment ? d.commentBegin : d.declBegin;
    unsigned ls = from;
    while (ls > 0 && text[ls - 1] != '\n')
      --ls;
    std::string indent = text.substr(ls, from - ls);
    bool own = indent.find_first_not_of(" \t") == std::string::npos;
    unsigned delBegin = own ? ls : from, delEnd = d.declEnd;
    for (unsigned k = delEnd; own && k < text.size() && (text[k] == ' ' || text[k] == '\t' || text[k] == '\n');
         ++k)
      if (text[k] == '\n') {
        delEnd = k + 1;
        delBegin = withBlankBefore(text, delBegin, delEnd);
        break;
      }
    auto dedent = [&](const std::string &str) {
      std::string o;
      size_t pos = 0;
      while (pos < str.size()) {
        size_t nl = str.find('\n', pos);
        std::string line = str.substr(pos, nl == std::string::npos ? std::string::npos : nl - pos + 1);
        if (own && !indent.empty() && line.compare(0, indent.size(), indent) == 0)
          line = line.substr(indent.size());
        o += line;
        if (nl == std::string::npos)
          break;
        pos = nl + 1;
      }
      return o;
    };
    std::string comment = d.hasComment ? dedent(text.substr(d.commentBegin, d.declBegin - d.commentBegin)) : "";
    std::string spec = d.definition ? "inline " : "";
    for (llvm::StringRef rest = llvm::StringRef(text).substr(d.declBegin, d.retBegin - d.declBegin); !rest.empty();) {
      auto [word, tail] = rest.trim().split(' ');
      rest = tail;
      if (!word.empty() && word != "static" && word != "virtual" && word != "inline" && word != "explicit")
        spec += word.str() + " ";
    }
    std::string head = text.substr(d.retBegin, d.lparen + 1 - d.retBegin);
    std::string rest = d.voidList ? "" : trim(text.substr(d.lparen + 1, d.rparen - d.lparen - 1));
    std::string plist = selfDecl.empty() ? rest : selfDecl + (rest.empty() ? "" : ", " + rest);
    unsigned tailEnd = d.definition ? d.bodyBegin : (text[d.declEnd - 1] == ';' ? d.declEnd - 1 : d.declEnd);
    std::string tail = tailEnd > d.qualEnd ? trim(text.substr(d.qualEnd, tailEnd - d.qualEnd)) : "";
    std::string body = d.definition ? dedent(rewritten(text, d.bodyBegin, d.bodyEnd, uses, self)) : "";
    std::string signature = head + plist + ")" + (tail.empty() ? "" : " " + tail);
    // A call left in the class's own inline bodies must see the function:
    // then it is declared before the class, after a forward declaration.
    bool early = std::any_of(f.calls.begin(), f.calls.end(), [&](const CallSite *c) {
      return c->file == d.file && d.topBegin <= c->at && c->at < d.classEnd;
    });
    if (early) {
      std::string plain = spec.rfind("inline ", 0) == 0 ? spec.substr(7) : spec;
      std::string fwd = d.indent + d.clsKey + " " + d.cls + ";\n";
      std::string lead = fwd;
      for (llvm::StringRef rest = comment; !rest.empty();) {
        auto [line, tail2] = rest.split('\n');
        lead += d.indent + line.str() + "\n";
        rest = tail2;
      }
      lead += d.indent + plain;
      Change c{d.topBegin, 0, lead + signature + ";\n\n"};
      c.nameIn = static_cast<int>(lead.size() + (d.nameAt - d.retBegin));
      out.push_back(c);
      if (d.definition) {
        Change def{d.classEnd, 0, "\n" + spec + signature + " " + body + "\n"};
        def.nameIn = static_cast<int>(1 + spec.size() + (d.nameAt - d.retBegin));
        out.push_back(def);
      }
    } else {
      std::string decl = comment + spec + signature + (d.definition ? " " + body : ";");
      Change c{d.classEnd, 0, "\n" + decl + "\n"};
      c.nameIn = static_cast<int>(1 + comment.size() + spec.size() + (d.nameAt - d.retBegin));
      out.push_back(c);
    }
    out.push_back({delBegin, delEnd - delBegin, ""});
    if (d.definition) {
      moved.insert({d.file, d.nameAt});
      movedBodies.push_back({d.file, d.bodyBegin, d.bodyEnd});
    }
  };

  // Free to member function: the class gets the declaration; a definition
  // becomes `C::f` without its first parameter, which becomes `this`.
  auto freeToMember = [&](const FnDecl &d, const std::string &text, std::vector<Change> &out) {
    if (d.thisInMacro)
      blocker("macro",
              "The body of '" + d.qualified + "' (" + where(d.path, d.line) +
                  ") uses its first parameter through a macro; change it by hand.",
              d.path);
    auto space = [](char c) { return c == ' ' || c == '\t'; };
    if (d.first) {
      // The member declaration, from the first declaration (with its defaults).
      std::string spec;
      for (llvm::StringRef rest = llvm::StringRef(text).substr(d.declBegin, d.retBegin - d.declBegin);
           !rest.empty();) {
        auto [word, tail] = rest.trim().split(' ');
        rest = tail;
        if (!word.empty() && word != "static" && word != "inline" && word != "extern")
          spec += word.str() + " ";
      }
      std::vector<std::string> ps;
      for (size_t i = 1; i < d.params.size(); ++i)
        ps.push_back(text.substr(d.params[i].begin, d.params[i].end - d.params[i].begin));
      if (d.variadic)
        ps.push_back("...");
      unsigned tailEnd = d.definition ? d.bodyBegin : (text[d.declEnd - 1] == ';' ? d.declEnd - 1 : d.declEnd);
      std::string tail = tailEnd > d.qualEnd ? trim(text.substr(d.qualEnd, tailEnd - d.qualEnd)) : "";
      std::string head = text.substr(d.retBegin, d.nameAt - d.retBegin) + d.name + "(";
      std::string member = spec + head + joined(ps) + ")" + (O.isConst ? " const" : "") +
                           (tail.empty() ? "" : " " + tail) + ";";
      std::string in = O.indent + "  ";
      std::string lead = O.ownLine ? (O.publicAtEnd ? "" : O.indent + "public:\n") : (O.publicAtEnd ? " " : " public: ");
      std::string comment;
      if (d.hasComment)
        for (llvm::StringRef rest = llvm::StringRef(text).substr(d.commentBegin, d.declBegin - d.commentBegin);
             !rest.empty();) {
          auto [line, tail2] = rest.split('\n');
          if (!line.trim().empty())
            comment += (O.ownLine ? in : "") + line.trim().str() + (O.ownLine ? "\n" : " ");
          rest = tail2;
        }
      std::string pre = lead + comment + (O.ownLine ? in : "");
      Change c{O.close, 0, pre + member + (O.ownLine ? "\n" : " ")};
      c.nameIn = static_cast<int>(pre.size() + spec.size() + head.size() - d.name.size() - 1);
      paths[O.file] = O.path;
      changes[O.file].push_back(c);
    }
    if (!d.definition) {
      // A free declaration goes, with its comment and its line.
      unsigned from = d.hasComment ? d.commentBegin : d.declBegin;
      unsigned ls = from;
      while (ls > 0 && text[ls - 1] != '\n')
        --ls;
      bool own = std::all_of(text.begin() + ls, text.begin() + from, space);
      unsigned delBegin = own ? ls : from, delEnd = d.declEnd;
      unsigned k = delEnd;
      while (k < text.size() && space(text[k]))
        ++k;
      if (own && k < text.size() && text[k] == '\n') {
        delEnd = k + 1;
        delBegin = withBlankBefore(text, delBegin, delEnd);
      }
      out.push_back({delBegin, delEnd - delBegin, ""});
      return;
    }
    // The definition: `C::f`, without the first parameter or defaults.
    std::string prefix = (d.ns == O.ns || O.ns.empty() ? "" : O.ns + "::") + O.cls + "::";
    out.push_back({d.nameAt, 0, prefix});
    const ParamInfo &p0 = d.params[0];
    if (d.params.size() > 1)
      out.push_back({p0.begin, d.params[1].begin - p0.begin, ""});
    else if (d.variadic && d.ellipsis)
      out.push_back({p0.begin, d.ellipsis - p0.begin, ""});
    else
      out.push_back({p0.begin, p0.end - p0.begin, ""});
    for (size_t i = 1; i < d.params.size(); ++i)
      if (d.params[i].hasDefault)
        out.push_back({d.params[i].beforeDefault, d.params[i].end - d.params[i].beforeDefault, ""});
    if (O.isConst)
      out.push_back({d.rparen + 1, 0, " const"});
    for (const ThisUse &u : sortedUses(d.selfUses))
      out.push_back({u.begin, u.end - u.begin, u.text});
  };

  for (const FnDecl *dp : f.decls) {
    const FnDecl &d = *dp;
    paths[d.file] = d.path;
    if (!d.refuse.empty()) {
      blocker("macro", "Cannot change '" + d.qualified + "' at " + where(d.path, d.line) + ": " + d.refuse + ".",
              d.path);
      continue;
    }
    const std::string &text = textOf(d.file, d.path);
    std::vector<Change> &out = changes[d.file];
    if (d.params.size() != n) {
      blocker("signature", "The declaration of '" + d.qualified + "' at " + where(d.path, d.line) + " has " +
                               std::to_string(d.params.size()) + " parameters, not " + std::to_string(n) + ".",
              d.path);
      continue;
    }
    if (toFree) {
      memberToFree(d, text, out);
      continue;
    }
    if (toMember) {
      freeToMember(d, text, out);
      continue;
    }
    bool home = isHome(d);
    std::vector<std::string> olds, nows;
    std::vector<std::pair<unsigned, unsigned>> slots;
    for (const ParamInfo &p : d.params) {
      slots.push_back({p.begin, p.end});
      olds.push_back(text.substr(p.begin, p.end - p.begin));
    }
    for (size_t j = 0; j < m; ++j) {
      const NewParam &q = np[j];
      std::optional<std::string> def = home ? newDefault(d.usr, j) : std::nullopt;
      if (q.object) {
        std::string ref = structRef(d.ns);
        nows.push_back(compose(obj.byValue ? ref : "const " + ref + " &", q.name) + (def ? " = " + *def : ""));
        // In the body, each member's uses read it from the object.
        if (d.definition)
          for (unsigned i : obj.members) {
            const ParamInfo &p = d.params[i];
            if (d.usedInMacro[i])
              blocker("macro",
                      "'" + p.name + "' is used through a macro in the body of '" + d.qualified + "' (" +
                          where(d.path, d.line) + "); it cannot become '" + q.name + "." + R.params[i].name +
                          "' there.",
                      d.path);
            for (unsigned u : d.uses[i])
              out.push_back({u, static_cast<unsigned>(p.name.size()), q.name + "." + R.params[i].name});
          }
        continue;
      }
      if (!q.from) {
        nows.push_back(compose(q.type, q.name) + (def ? " = " + *def : ""));
        continue;
      }
      unsigned i = *q.from;
      const ParamInfo &p = d.params[i];
      bool rename = renamed[i] && !p.name.empty() && p.name == R.params[i].name;
      std::string nm = rename ? q.name : p.name;
      std::string base;
      if (retyped[i])
        base = compose(q.type, nm);
      else if (rename)
        base = text.substr(p.begin, p.nameAt - p.begin) + nm +
               text.substr(p.nameAt + p.name.size(), p.beforeDefault - p.nameAt - p.name.size());
      else if (p.hasDefault && def && *def == p.defaultText)
        base = olds[i]; // as written, its default included
      else
        base = text.substr(p.begin, p.beforeDefault - p.begin);
      if (def && !(base == olds[i] && p.hasDefault))
        base += " = " + *def;
      nows.push_back(base);
      // The body follows a renamed parameter.
      if (rename && d.definition) {
        if (d.usedInMacro[i])
          blocker("macro",
                  "'" + p.name + "' is used through a macro in the body of '" + d.qualified + "' (" +
                      where(d.path, d.line) + "); rename it there by hand first.",
                  d.path);
        for (unsigned u : d.uses[i])
          out.push_back({u, static_cast<unsigned>(p.name.size()), q.name});
      }
    }
    // A removed parameter the body still uses.
    if (d.definition)
      for (size_t i = 0; i < n; ++i)
        if (newIndex[i] < 0 && (!d.uses[i].empty() || d.usedInMacro[i]))
          blocker("removedUsed",
                  "The body of '" + d.qualified + "' (" + where(d.path, d.line) + ") uses '" + d.params[i].name +
                      "', which is removed.",
                  d.path);
    if (n == 0 && d.voidList) {
      if (m > 0)
        out.push_back({d.voidBegin, d.voidEnd - d.voidBegin, joined(nows)});
    } else if (n == 0 && d.variadic && m > 0) {
      out.push_back({d.lparen + 1, 0, joined(nows) + ", "});
    } else if (m == 0 && n > 0 && d.variadic && d.ellipsis) {
      out.push_back({slots[0].first, d.ellipsis - slots[0].first, ""});
    } else {
      listEdits(out, slots, olds, nows, d.lparen + 1);
      if (m == 0 && n > 0 && !f.cxx)
        out.push_back({d.lparen + 1, 0, "void"});
    }

    if (newReturn) {
      if (d.hasReturn)
        out.push_back({d.retBegin, d.retEnd - d.retBegin, *newReturn});
      else
        blocker("macro", "The return type of '" + d.qualified + "' at " + where(d.path, d.line) +
                             " is not written where it can be changed.",
                d.path);
    }
    if (newConst) {
      if (*newConst)
        out.push_back({d.rparen + 1, 0, " const"});
      else if (d.constWritten)
        out.push_back({d.constBegin, d.constEnd - d.constBegin, ""});
      else
        blocker("macro", "The const of '" + d.qualified + "' at " + where(d.path, d.line) +
                             " is not written where it can be removed.",
                d.path);
    }
    if (newNoexcept) {
      if (d.exception < 0)
        blocker("macro", "The exception specification of '" + d.qualified + "' at " + where(d.path, d.line) +
                             " is not written where it can be changed.",
                d.path);
      else if (*newNoexcept && d.exception == 0)
        out.push_back({d.qualEnd, 0, " noexcept"});
      else if (*newNoexcept)
        out.push_back({d.qualEnd, d.excEnd - d.qualEnd, " noexcept"});
      else if (d.exception > 0)
        out.push_back({d.qualEnd, d.excEnd - d.qualEnd, ""});
      if (*newNoexcept && !d.throws.empty())
        warning("mayThrow",
                "'" + d.qualified + "' (" + where(d.path, d.line) +
                    ") has a throw expression: if it throws out of a noexcept function, the program terminates.",
                d.path);
    }
    if (newStatic) {
      if (d.usesThis)
        blocker("usesThis",
                "The body of '" + d.qualified + "' uses this (" + where(d.path, d.usesThis) +
                    "): it cannot be static.",
                d.path);
      // The qualifiers after ')' go: `const`, `volatile`, `&`, `&&`.
      if (d.qualEnd > d.rparen + 1)
        out.push_back({d.rparen + 1, d.qualEnd - d.rparen - 1, ""});
      if (d.first) {
        if (d.hasReturn)
          out.push_back({d.retBegin, 0, "static "});
        else
          blocker("macro", "The return type of '" + d.qualified + "' at " + where(d.path, d.line) +
                               " is not written where `static` can go.",
                  d.path);
      }
    }
    if (newNodiscard) {
      if (*newNodiscard && d.first)
        out.push_back({d.declBegin, 0, "[[nodiscard]] "});
      else if (!*newNodiscard && d.nodiscardWritten)
        out.push_back({d.nodiscardBegin, d.nodiscardEnd - d.nodiscardBegin, ""});
    }
  }

  // The calls.
  size_t todoCalls = 0;
  for (const CallSite *cp : f.calls) {
    const CallSite &c = *cp;
    paths[c.file] = c.path;
    if (toFree) {
      // `o.f(a)` → `f(o, a)`, `p->f(a)` → `f(*p, a)`, `f(a)` in the class →
      // `f(*this, a)` (`self` in its own body), `C::f(a)` → `f(a)`.
      if (c.inMacro) {
        blocker("macro",
                "The call of '" + f.name + "' at " + where(c.path, c.line) + " is in the body of macro " + c.macro +
                    "; change the macro by hand.",
                c.path);
        continue;
      }
      bool inMoved = std::any_of(movedBodies.begin(), movedBodies.end(), [&](const auto &b) {
        return std::get<0>(b) == c.file && std::get<1>(b) <= c.at && c.at < std::get<2>(b);
      });
      bool nested = c.form == 1 && std::any_of(f.calls.begin(), f.calls.end(), [&](const CallSite *o) {
                      return o != cp && o->file == c.file && o->at >= c.objBegin && o->at < c.objEnd;
                    });
      if (!c.written || inMoved || nested) {
        blocker("macro",
                "The call at " + where(c.path, c.line) +
                    (inMoved ? " is in the body defined in the class; move the definition out of the class first."
                             : " cannot be rewritten as written; change it by hand."),
                c.path);
        continue;
      }
      const std::string &text = textOf(c.file, c.path);
      std::vector<Change> &out = changes[c.file];
      bool inTarget = std::any_of(f.decls.begin(), f.decls.end(), [&](const FnDecl *d) {
        return d->definition && d->file == c.file && d->bodyBegin <= c.at && c.at < d->bodyEnd;
      });
      std::string obj;
      if (c.form == 1) {
        std::string ot = text.substr(c.objBegin, c.objEnd - c.objBegin);
        if (R.isStatic) {
          if (c.objSideEffects)
            warning("sideEffects",
                    "The call at " + where(c.path, c.line) + " is made through '" + ot +
                        "', which has side effects and is no longer evaluated.",
                    c.path);
        } else if (squeeze(ot) == "this") {
          obj = inTarget ? self : "*this";
        } else {
          obj = c.arrow ? "*" + ot : ot;
        }
        out.push_back({c.objBegin, c.at - c.objBegin, ""});
      } else {
        if (auto q = qualifierBefore(text, c.at, R.cls))
          out.push_back({*q, c.at - *q, ""});
        if (c.form == 2 && !R.isStatic)
          obj = inTarget ? self : "*this";
      }
      if (!obj.empty()) {
        unsigned lp = c.at + static_cast<unsigned>(f.name.size());
        while (lp < text.size() && std::isspace(static_cast<unsigned char>(text[lp])))
          ++lp;
        if (lp >= text.size() || text[lp] != '(') {
          blocker("macro", "The call at " + where(c.path, c.line) + " cannot be rewritten as written.", c.path);
          continue;
        }
        out.push_back({lp + 1, 0, obj + (c.args.empty() ? "" : ", ")});
      }
      continue;
    }
    if (toMember) {
      // `f(o, a)` → `o.f(a)`, `f(p, a)` → `p->f(a)`.
      if (c.inMacro || !c.written || c.args.empty()) {
        blocker("macro",
                "The call of '" + f.name + "' at " + where(c.path, c.line) +
                    (c.inMacro ? " is in the body of macro " + c.macro + "; change the macro by hand."
                               : " cannot be rewritten as written; change it by hand."),
                c.path);
        continue;
      }
      const std::string &text = textOf(c.file, c.path);
      std::vector<Change> &out = changes[c.file];
      std::string obj = trim(c.args[0].text);
      bool arrow = O.ptr;
      llvm::StringRef rest = llvm::StringRef(obj).drop_front().ltrim();
      if (!arrow && obj.size() > 1 && obj[0] == '*' && postfixAsWritten(rest)) {
        obj = rest.str();
        arrow = true;
      } else if (arrow && obj.size() > 1 && obj[0] == '&' && postfixAsWritten(rest)) {
        obj = rest.str();
        arrow = false;
      } else if (!postfixAsWritten(obj)) {
        obj = "(" + obj + ")";
      }
      unsigned callee = qualifiedStart(text, c.at);
      out.push_back({callee, c.at - callee, obj + (arrow ? "->" : ".")});
      if (c.args.size() > 1)
        out.push_back({c.args[0].begin, c.args[1].begin - c.args[0].begin, ""});
      else
        out.push_back({c.args[0].begin, c.args[0].end - c.args[0].begin, ""});
      continue;
    }
    const size_t w = c.args.size();
    struct Value {
      std::string text;
      bool omittable = false;
    };
    std::vector<Value> values;
    bool missing = false;
    for (size_t j = 0; j < m; ++j) {
      const NewParam &q = np[j];
      if (q.from) {
        unsigned i = *q.from;
        if (i < w) {
          values.push_back({c.args[i].text, false});
          continue;
        }
        auto od = oldDefault(c.usr, i);
        auto nd = newDefault(c.usr, j);
        if (!od) {
          missing = true; // the call passes fewer arguments than it can
          break;
        }
        values.push_back({*od, nd && *nd == *od});
        continue;
      }
      if (q.object) {
        // The arguments it takes; omitted ones keep their member initializers.
        std::vector<std::string> parts;
        for (unsigned i : obj.members)
          if (i < w)
            parts.push_back(c.args[i].text);
        if (parts.empty() && q.hasDef)
          values.push_back({"{}", true});
        else if (f.cxx)
          values.push_back({structRef(c.ns) + "{" + joined(parts) + "}", false});
        else
          values.push_back({"(" + structRef("") + "){" + joined(parts) + "}", false});
        continue;
      }
      if (q.valueKind == "literal")
        values.push_back({q.valueText, false});
      else if (q.valueKind == "todo")
        values.push_back({"/* TODO: " + q.name + " */ {}", false});
      else
        values.push_back({q.def, true});
    }
    if (missing)
      continue;
    // A variadic function's extra arguments stay, after every fixed one.
    bool extras = R.variadic && w > n;
    while (!extras && !values.empty() && values.back().omittable)
      values.pop_back();
    std::vector<std::string> nows, olds;
    for (const Value &v : values)
      nows.push_back(v.text);
    for (size_t i = n; extras && i < w; ++i)
      nows.push_back(c.args[i].text);
    for (const Arg &a : c.args)
      olds.push_back(a.text);
    if (nows == olds)
      continue;
    if (c.inMacro) {
      blocker("macro",
              "The call of '" + f.name + "' at " + where(c.path, c.line) + " is in the body of macro " + c.macro +
                  "; change the macro by hand.",
              c.path);
      continue;
    }
    if (!c.written) {
      blocker("macro",
              "The arguments of the call at " + where(c.path, c.line) + " are not all written in the file.", c.path);
      continue;
    }
    std::vector<std::pair<unsigned, unsigned>> slots;
    for (const Arg &a : c.args)
      slots.push_back({a.begin, a.end});
    listEdits(changes[c.file], slots, olds, nows, c.rparen);
    for (size_t j = 0; j < m; ++j)
      if (!np[j].from && np[j].valueKind == "todo" && j < nows.size())
        ++todoCalls;
    // Arguments that are no longer evaluated, or in another order.
    for (size_t i = 0; i < w; ++i)
      if (c.args[i].sideEffects && (i >= n || newIndex[i] < 0))
        warning("sideEffects",
                "The call at " + where(c.path, c.line) + " passes '" + c.args[i].text +
                    "', which has side effects and is no longer evaluated.",
                c.path);
    for (size_t a = 0; a < w; ++a)
      for (size_t b = a + 1; b < w; ++b)
        if (a < n && b < n && c.args[a].sideEffects && c.args[b].sideEffects && newIndex[a] >= 0 &&
            newIndex[b] >= 0 && newIndex[a] > newIndex[b])
          warning("sideEffects",
                  "The call at " + where(c.path, c.line) + " evaluates '" + c.args[a].text + "' and '" +
                      c.args[b].text + "', which have side effects, in another order now.",
                  c.path);
  }
  if (todoCalls > 0)
    warning("todo",
            std::to_string(todoCalls) + " call" + (todoCalls == 1 ? "" : "s") +
                " get a /* TODO */ marker with {} for the new parameter: give each its value.",
            s->file);

  // What cannot follow: the address taken, dependent calls, inactive code.
  std::set<std::pair<std::string, unsigned>> covered;
  for (const FnDecl *d : f.decls)
    covered.insert({d->file, d->nameAt});
  for (const CallSite *c : f.calls)
    covered.insert({c->file, c->at});
  std::set<std::pair<std::string, unsigned>> listed;
  for (const Unit &u : f.units) {
    for (const Mention &a : u.addresses) {
      if (!f.component.count(a.usr) || !listed.insert({a.file, a.at}).second)
        continue;
      covered.insert({a.file, a.at});
      if (typeChanges)
        blocker("addressTaken",
                "'" + f.name + "' is used without being called at " + where(a.path, a.line) +
                    " (its address, a callback): its type changes there. Change that use by hand.",
                a.path);
    }
    for (const Mention &dm : u.dependent) {
      if (!listed.insert({dm.file, dm.at}).second)
        continue;
      covered.insert({dm.file, dm.at});
      bool may = dm.candidates.empty() || std::any_of(dm.candidates.begin(), dm.candidates.end(), [&](const auto &c) {
                   return f.component.count(c) > 0;
                 });
      if (may && (reordered || defaultsChange))
        warning("dependent",
                "The call at " + where(dm.path, dm.line) + " is in a template and may call '" + f.name +
                    "'; it is not changed. Check it.",
                dm.path);
    }
  }
  if (reordered || defaultsChange || newReturn || newConst || newNoexcept || newStatic) {
    // In the candidates and the files that declare the function.
    std::set<std::string> scanned;
    for (const std::string &c : s->files)
      scanned.insert(fileKey(c));
    for (const FnDecl *d : f.decls)
      scanned.insert(d->file);
    std::set<std::pair<std::string, unsigned>> inactive;
    for (const Unit &u : f.units)
      for (const auto &[key, ranges] : u.skipped) {
        auto p = u.paths.find(key);
        if (p == u.paths.end() || !scanned.count(key))
          continue;
        const std::string &text = textOf(key, p->second);
        for (const auto &[b, e] : ranges)
          for (size_t at = text.find(f.name, b); at != std::string::npos && at < e;
               at = text.find(f.name, at + 1)) {
            auto ident = [](char ch) { return std::isalnum(static_cast<unsigned char>(ch)) || ch == '_'; };
            if ((at > 0 && ident(text[at - 1])) || (at + f.name.size() < text.size() && ident(text[at + f.name.size()])))
              continue;
            if (!covered.count({key, static_cast<unsigned>(at)}) && inactive.insert({key, at}).second)
              warning("inactive",
                      "'" + f.name + "' at " + where(p->second, lineOf(text, static_cast<unsigned>(at))) +
                          " is in code a configuration does not compile: it is not changed.",
                      p->second);
          }
      }
  }

  // The planned texts, and the edits as planRename gives them.
  json::Array edits;
  std::set<std::pair<std::string, unsigned>> inserted; // declarations the change writes, where their names are
  std::vector<Overlay> after = s->overlays;
  std::map<std::string, std::vector<Change>> sorted;
  for (auto &[key, cs] : changes) {
    if (cs.empty())
      continue;
    std::sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) {
      return a.offset != b.offset ? a.offset < b.offset : a.length < b.length;
    });
    cs.erase(std::unique(cs.begin(), cs.end(),
                         [](const Change &a, const Change &b) {
                           return a.offset == b.offset && a.length == b.length && a.text == b.text;
                         }),
             cs.end());
    for (size_t k = 1; k < cs.size(); ++k)
      if (cs[k].offset < cs[k - 1].offset + cs[k - 1].length)
        return fail("internal: overlapping edits in " + paths[key]);
    const std::string &text = textOf(key, paths[key]);
    std::string out;
    size_t at = 0;
    for (const Change &c : cs) {
      out.append(text, at, c.offset - at);
      if (c.nameIn >= 0)
        inserted.insert({key, static_cast<unsigned>(out.size() + static_cast<size_t>(c.nameIn))});
      out += c.text;
      at = c.offset + c.length;
      edits.push_back(json::Object{{"path", paths[key]},
                                   {"offset", static_cast<int64_t>(c.offset)},
                                   {"length", static_cast<int64_t>(c.length)},
                                   {"newText", c.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    }
    out.append(text, at, std::string::npos);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({paths[key], out});
    sorted[key] = cs;
  }
  if (edits.empty() && notes.empty())
    return fail("Nothing to change.");

  // Where a position before the change is after it.
  auto shift = [&](const std::string &key, unsigned o) {
    long d = 0;
    auto it = sorted.find(key);
    if (it != sorted.end())
      for (const Change &c : it->second)
        if (c.offset + c.length <= o && !(c.length > 0 && c.offset == o))
          d += static_cast<long>(c.text.size()) - static_cast<long>(c.length);
    return static_cast<unsigned>(static_cast<long>(o) + d);
  };
  // What every name in a changed body must refer to afterwards.
  std::map<std::string, std::map<unsigned, std::string>> expected;
  std::map<std::string, std::map<unsigned, std::string>> context; // file → offset → function
  for (const FnDecl *d : f.decls) {
    if (!d->definition || !sorted.count(d->file) || moved.count({d->file, d->nameAt}))
      continue;
    for (const auto &[o, key] : d->bindings) {
      std::string k = key;
      if (llvm::StringRef(key).starts_with("param:")) {
        int i = std::stoi(key.substr(6));
        if (i < 0 || static_cast<size_t>(i) >= n || newIndex[i] < 0)
          continue;
        k = "param:" + std::to_string(newIndex[i]);
      } else if (llvm::StringRef(key).starts_with("local:")) {
        k = "local:" + std::to_string(shift(d->file, static_cast<unsigned>(std::stoul(key.substr(6)))));
      }
      expected[d->file][shift(d->file, o)] = k;
      context[d->file][shift(d->file, o)] = d->qualified;
    }
  }

  // Parse every candidate again in every configuration.
  Places declsAfter = inserted;
  for (const FnDecl *d : f.decls)
    if (!(toFree && d->first) && !(toMember && !d->definition)) // declarations that are gone
      declsAfter.insert({d->file, shift(d->file, d->nameAt)});
  std::map<std::pair<std::string, unsigned>, const CallSite *> callAt;
  for (const CallSite *c : f.calls)
    callAt[{c->file, shift(c->file, c->at)}] = c;
  // Calls of other functions of that name: they must not become ours.
  std::map<std::pair<std::string, unsigned>, const CallSite *> otherAt;
  for (const Unit &u : f.units)
    for (const CallSite &c : u.calls)
      if (std::pair at{c.file, shift(c.file, c.at)}; !c.inMacro && !callAt.count(at))
        otherAt[at] = &c;
  struct Recheck {
    std::vector<Error> errors;
    Rebound rebound;
  };
  std::vector<Recheck> rechecks(f.units.size());
  parallel(
      f.units.size(),
      [&](size_t k) {
        const Task &t = s->tasks[k / s->files.size()];
        rechecks[k].errors = run(t, f.units[k].file, after, [&] {
          return std::make_unique<Rebind>(declsAfter, f.name, rechecks[k].rebound);
        });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  json::Array parses;
  std::set<std::string> reported, clashes;
  for (size_t k = 0; k < f.units.size(); ++k) {
    const Unit &u = f.units[k];
    parses.push_back(json::Object{
        {"config", u.config}, {"file", u.file}, {"ok", true}, {"errors", static_cast<int64_t>(u.errors.size())}});
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[ef, line, msg] : u.errors)
      old.insert({ef, msg});
    for (const auto &[ef, line, msg] : rechecks[k].errors) {
      auto it = old.find({ef, msg});
      if (it != old.end()) {
        old.erase(it);
        continue;
      }
      std::string at = llvm::sys::path::filename(ef).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(at).second)
        notes.push_back(note("newError", "warning", "After the change: " + at, ef));
    }
    for (const auto &[place, ours] : rechecks[k].rebound.calls) {
      if (auto o = otherAt.find(place); ours && o != otherAt.end()) {
        std::string msg = "After the change, the call at " + where(o->second->path, o->second->line) +
                          ", which calls another overload, would call this '" + f.name + "'.";
        if (clashes.insert(msg).second)
          notes.push_back(note("clash", "blocker", msg, o->second->path));
      }
      auto c = callAt.find(place);
      if (c == callAt.end() || ours)
        continue;
      std::string msg = "After the change, the call at " + where(c->second->path, c->second->line) +
                        " would call another function named '" + f.name + "' (an overload).";
      if (clashes.insert(msg).second)
        notes.push_back(note("clash", "blocker", msg, c->second->path));
    }
    for (const auto &[key, got] : rechecks[k].rebound.bindings) {
      auto want = expected.find(key);
      if (want == expected.end())
        continue;
      for (const auto &[o, k2] : want->second) {
        auto g = got.find(o);
        if (g == got.end() || g->second == k2)
          continue;
        const std::string *t = nullptr;
        for (const Overlay &ov : after)
          if (fileKey(ov.path) == key)
            t = &ov.text;
        std::string name;
        if (t)
          for (size_t e = o; e < t->size() && (std::isalnum(static_cast<unsigned char>((*t)[e])) || (*t)[e] == '_');
               ++e)
            name += (*t)[e];
        std::string msg = "In '" + context[key][o] + "', '" + name +
                          "' would refer to another declaration after the change (a parameter's new name hides it, "
                          "or it hides a parameter).";
        if (clashes.insert(msg).second)
          notes.push_back(note("clash", "blocker", msg, paths.count(key) ? paths[key] : key));
      }
    }
  }
  if (!reported.empty())
    notes.push_back(note("compile", "blocker",
                         "The changed code does not compile (" + *reported.begin() + ").", s->file));

  json::Array declarations;
  for (const FnDecl *d : f.decls)
    declarations.push_back(d->path);
  return json::Object{
      {"symbol", json::Object{{"name", f.name}, {"newName", ""}, {"kind", "function"},
                              {"declarations", std::move(declarations)}}},
      {"edits", std::move(edits)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
      {"creates", json::Array{}},
  };
}

} // namespace opcode
