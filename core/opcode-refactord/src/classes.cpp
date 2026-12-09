// Class refactorings (R2, ADR-024): class/describe and class/plan.
#include "classes.h"

#include "ast.h"
#include "move_internal.h"

#include <clang/AST/Attr.h>
#include <clang/AST/ExprCXX.h>
#include <clang/AST/RecursiveASTVisitor.h>
#include <clang/AST/TypeLoc.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Lex/Lexer.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;
using mv::Change;

namespace {

std::string where(const std::string &path, unsigned line) {
  return llvm::sys::path::filename(path).str() + ":" + std::to_string(line);
}

std::string pathOf(const clang::SourceManager &sm, clang::SourceLocation loc) {
  auto entry = sm.getFileEntryRefForID(sm.getFileID(sm.getFileLoc(loc)));
  if (!entry)
    return {};
  llvm::SmallString<256> path(entry->getName());
  sm.getFileManager().makeAbsolutePath(path);
  return path.str().str();
}

const char *label(clang::AccessSpecifier a) {
  return a == clang::AS_public ? "public" : a == clang::AS_protected ? "protected" : "private";
}

// ---------------------------------------------------------------------------
// What a class is made of

/// An out-of-line definition of a member: `R C::f(...) {...}`.
struct Def {
  std::string file, path;
  unsigned qualBegin = 0, nameAt = 0, line = 0; // `C::` is [qualBegin, nameAt)
  unsigned begin = 0, end = 0;                  // its whole lines
  std::set<std::string> uses;                   // members of the class it uses
};

struct Member {
  std::string name, usr, kind, signature, refuse;
  clang::AccessSpecifier access = clang::AS_public;
  bool isVirtual = false, isPure = false, isStatic = false, hasOverride = false, definedInClass = false;
  unsigned spanBegin = 0, spanEnd = 0; // the declaration as written (its `;` not included)
  unsigned begin = 0, end = 0;         // its whole lines, comment included
  unsigned overrideAt = 0;             // methods: the end of the declarator
  std::set<std::string> uses;          // members of the class its body in the class uses
  std::vector<Def> defs;
};

struct Klass {
  bool found = false;
  std::string refuse;
  std::string name, usr, qualified, ns, file, path, indent;
  unsigned topBegin = 0;
  unsigned baseAt = 0; // where `: public X` or `, public X` goes
  bool hasBases = false;
  unsigned close = 0;
  bool closeOwnLine = true;
  clang::AccessSpecifier endAccess = clang::AS_private;
  std::vector<Member> members;
  int at = -1;
  struct Base {
    std::string name, usr;
    bool inProject = false;
  };
  std::vector<Base> bases;
  std::vector<Klass> baseClasses; // the direct bases defined in the project
  std::set<std::string> names;    // every member name
};

/// The members of `rec` that a body uses (through `this`, or static ones).
struct BodyUses : clang::RecursiveASTVisitor<BodyUses> {
  std::string recUsr;
  std::set<std::string> out;
  bool ofClass(const clang::Decl *d) {
    const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(d->getDeclContext());
    return r && declUsr(r) == recUsr;
  }
  bool VisitMemberExpr(clang::MemberExpr *m) {
    if (llvm::isa<clang::CXXThisExpr>(m->getBase()->IgnoreParenImpCasts()) && ofClass(m->getMemberDecl()))
      out.insert(declUsr(m->getMemberDecl()));
    return true;
  }
  bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
    if (ofClass(r->getDecl()))
      out.insert(declUsr(r->getDecl()));
    return true;
  }
};

std::set<std::string> usesIn(const clang::Stmt *body, const std::string &recUsr) {
  BodyUses v;
  v.recUsr = recUsr;
  if (body)
    v.TraverseStmt(const_cast<clang::Stmt *>(body));
  return v.out;
}

/// Where a method's declarator ends: after its qualifiers, exception
/// specification and trailing return type (where `override` goes).
std::optional<unsigned> declaratorEnd(const clang::CXXMethodDecl *m, const clang::SourceManager &sm,
                                      const clang::LangOptions &lo) {
  clang::FunctionTypeLoc ftl = m->getFunctionTypeLoc();
  if (!ftl)
    return std::nullopt;
  clang::SourceLocation rp = ftl.getRParenLoc();
  if (rp.isMacroID())
    return std::nullopt;
  unsigned end = sm.getFileOffset(rp) + 1;
  clang::SourceLocation at = rp;
  for (;;) {
    auto t = clang::Lexer::findNextToken(at, sm, lo);
    if (!t)
      break;
    llvm::StringRef word = t->is(clang::tok::raw_identifier) ? t->getRawIdentifier() : "";
    if (word != "const" && word != "volatile" && !t->isOneOf(clang::tok::amp, clang::tok::ampamp))
      break;
    end = sm.getFileOffset(t->getLocation()) + t->getLength();
    at = t->getLocation();
  }
  auto tokenEnd = [&](clang::SourceLocation l) {
    clang::SourceLocation e = clang::Lexer::getLocForEndOfToken(l, 0, sm, lo);
    return sm.getFileOffset(e);
  };
  if (auto fpt = ftl.getAs<clang::FunctionProtoTypeLoc>()) {
    clang::SourceRange er = fpt.getExceptionSpecRange();
    if (er.isValid() && !er.getEnd().isMacroID())
      end = std::max(end, tokenEnd(er.getEnd()));
  }
  if (const auto *fpt = m->getType()->getAs<clang::FunctionProtoType>(); fpt && fpt->hasTrailingReturn()) {
    clang::SourceRange rr = m->getReturnTypeSourceRange();
    if (rr.isValid() && !rr.getEnd().isMacroID())
      end = std::max(end, tokenEnd(rr.getEnd()));
  }
  return end;
}

/// The class, its members and where things go in it.
void describeRecord(clang::ASTContext &ctx, const clang::CXXRecordDecl *rec, Klass &k, bool withBases) {
  const clang::SourceManager &sm = ctx.getSourceManager();
  const clang::LangOptions &lo = ctx.getLangOpts();
  k.found = true;
  k.name = rec->getName().str();
  k.usr = declUsr(rec);
  k.qualified = rec->getQualifiedNameAsString();
  if (rec->isUnion() || !rec->getIdentifier()) {
    k.refuse = "it is a union or has no name";
    return;
  }
  if (rec->getDescribedClassTemplate() || llvm::isa<clang::ClassTemplateSpecializationDecl>(rec) ||
      rec->isDependentContext()) {
    k.refuse = "it is a class template";
    return;
  }
  if (sm.isInSystemHeader(rec->getLocation())) {
    k.refuse = "it is declared in a system header";
    return;
  }
  if (rec->getDeclContext()->isRecord() || rec->isLocalClass()) {
    k.refuse = "it is a nested or local class";
    return;
  }
  auto begin = mv::placeOf(sm, rec->getBeginLoc());
  auto lbrace = mv::placeOf(sm, rec->getBraceRange().getBegin());
  auto close = mv::placeOf(sm, rec->getBraceRange().getEnd());
  if (!begin || !lbrace || !close || begin->first != close->first || lbrace->first != close->first) {
    k.refuse = "its definition is written in a macro";
    return;
  }
  k.file = begin->first;
  k.path = pathOf(sm, rec->getBeginLoc());
  std::string text = sm.getBufferData(sm.getFileID(sm.getFileLoc(rec->getBeginLoc()))).str();
  k.indent = indentOf(text, begin->second);
  k.topBegin = lineStartOf(text, begin->second);
  if (!llvm::StringRef(text).slice(k.topBegin, begin->second).trim().empty())
    k.topBegin = begin->second;
  // Comment lines directly above go with the class.
  while (k.topBegin > 0) {
    unsigned prev = lineStartOf(text, k.topBegin - 1);
    if (!llvm::StringRef(text).slice(prev, k.topBegin).trim().starts_with("//"))
      break;
    k.topBegin = prev;
  }
  unsigned b = lbrace->second;
  while (b > 0 && std::isspace(static_cast<unsigned char>(text[b - 1])))
    --b;
  k.baseAt = b;
  k.hasBases = rec->getNumBases() > 0;
  k.ns = mv::qualifierOf(rec->getDeclContext()).value_or("");
  k.closeOwnLine = llvm::StringRef(text).slice(lineStartOf(text, close->second), close->second).trim().empty();
  k.close = k.closeOwnLine ? lineStartOf(text, close->second) : close->second;
  for (const clang::CXXBaseSpecifier &bs : rec->bases()) {
    Klass::Base base;
    const clang::CXXRecordDecl *br = bs.getType()->getAsCXXRecordDecl();
    base.name = br ? br->getName().str() : bs.getType().getAsString();
    if (br && br->getDefinition() && !sm.isInSystemHeader(br->getLocation())) {
      base.inProject = true;
      base.usr = declUsr(br);
      if (withBases) {
        Klass bk;
        describeRecord(ctx, br->getDefinition(), bk, false);
        k.baseClasses.push_back(std::move(bk));
      }
    }
    k.bases.push_back(std::move(base));
  }

  clang::AccessSpecifier access = rec->isClass() ? clang::AS_private : clang::AS_public;
  clang::PrintingPolicy policy(lo);
  for (const clang::Decl *x : rec->decls()) {
    if (x->isImplicit())
      continue;
    if (const auto *as = llvm::dyn_cast<clang::AccessSpecDecl>(x)) {
      access = as->getAccess();
      continue;
    }
    const auto *nd = llvm::dyn_cast<clang::NamedDecl>(x);
    if (!nd)
      continue;
    Member m;
    m.name = nd->getNameAsString();
    m.usr = declUsr(nd);
    m.access = nd->getAccess();
    k.names.insert(m.name);
    const clang::Decl *decl = x;
    if (const auto *ft = llvm::dyn_cast<clang::FunctionTemplateDecl>(x)) {
      m.kind = "other";
      m.refuse = "it is a member template";
      decl = ft;
    } else if (const auto *f = llvm::dyn_cast<clang::FieldDecl>(x)) {
      m.kind = "field";
      m.signature = f->getType().getAsString(policy) + " " + m.name;
    } else if (const auto *v = llvm::dyn_cast<clang::VarDecl>(x)) {
      m.kind = "static";
      m.isStatic = true;
      m.signature = "static " + v->getType().getAsString(policy) + " " + m.name;
    } else if (const auto *md = llvm::dyn_cast<clang::CXXMethodDecl>(x)) {
      m.kind = llvm::isa<clang::CXXConstructorDecl>(md)  ? "constructor"
               : llvm::isa<clang::CXXDestructorDecl>(md) ? "destructor"
                                                          : "method";
      m.isVirtual = md->isVirtual();
      m.isPure = md->isPureVirtual();
      m.isStatic = md->isStatic();
      m.hasOverride = md->hasAttr<clang::OverrideAttr>();
      m.definedInClass = md->doesThisDeclarationHaveABody();
      std::string params;
      for (const clang::ParmVarDecl *p : md->parameters())
        params += (params.empty() ? "" : ", ") + p->getType().getAsString(policy);
      m.signature = (llvm::isa<clang::CXXConstructorDecl, clang::CXXDestructorDecl>(md)
                         ? ""
                         : md->getReturnType().getAsString(policy) + " ") +
                    m.name + "(" + params + ")" + (md->isConst() ? " const" : "");
      if (auto e = declaratorEnd(md, sm, lo))
        m.overrideAt = *e;
      if (m.definedInClass)
        m.uses = usesIn(md->getBody(), k.usr);
      if (md->isOverloadedOperator() || llvm::isa<clang::CXXConversionDecl>(md))
        m.refuse = "it is an operator";
    } else {
      m.kind = llvm::isa<clang::TypeDecl>(nd) ? "type" : "other";
    }
    auto s = spanOf(decl, ctx);
    if (!s || s->file != k.file) {
      m.refuse = "it is declared in a macro";
    } else {
      m.spanBegin = s->begin;
      m.spanEnd = s->end;
      auto [wb, we] = mv::wholeLines(text, s->begin, s->end);
      // Not the blank line wholeLines takes along: members stay apart.
      while (we > wb + 1 && text[we - 1] == '\n' && text[we - 2] == '\n')
        --we;
      m.begin = wb;
      m.end = we;
    }
    k.members.push_back(std::move(m));
  }
  // Members declared together (`int w, h;`) move together or not at all.
  for (size_t i = 0; i < k.members.size(); ++i)
    for (size_t j = 0; j < k.members.size(); ++j)
      if (i != j && k.members[i].spanBegin == k.members[j].spanBegin && k.members[i].kind == "field")
        k.members[i].refuse = "it is declared together with '" + k.members[j].name + "'; split the declaration first";
  k.endAccess = access;
}

/// The class at the cursor: its name, or a member of it.
class ClassAt : public clang::ASTConsumer {
public:
  ClassAt(Klass &k, unsigned offset) : k_(k), offset_(offset) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct V : clang::RecursiveASTVisitor<V> {
      ClassAt &self;
      clang::ASTContext &ctx;
      const clang::CXXRecordDecl *rec = nullptr;
      const clang::Decl *member = nullptr;
      bool at(clang::SourceLocation loc) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        if (loc.isInvalid() || loc.isMacroID() || !sm.isInMainFile(loc))
          return false;
        unsigned o = sm.getFileOffset(loc);
        unsigned len = clang::Lexer::MeasureTokenLength(loc, sm, ctx.getLangOpts());
        return self.offset_ >= o && self.offset_ <= o + len;
      }
      void hit(const clang::CXXRecordDecl *r, const clang::Decl *m) {
        if (!rec && r && r->getDefinition()) {
          rec = r->getDefinition();
          member = m;
        }
      }
      bool VisitCXXRecordDecl(clang::CXXRecordDecl *r) {
        if (at(r->getLocation()))
          hit(r, nullptr);
        return true;
      }
      bool VisitNamedDecl(clang::NamedDecl *d) {
        if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(d->getDeclContext()); r && at(d->getLocation()))
          hit(r, d);
        return true;
      }
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        if (const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(f); m && at(f->getLocation()))
          hit(m->getParent(), m->getCanonicalDecl());
        return true;
      }
      bool VisitMemberExpr(clang::MemberExpr *e) {
        if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(e->getMemberDecl()->getDeclContext());
            r && at(e->getMemberLoc()))
          hit(r, e->getMemberDecl());
        return true;
      }
    } v{{}, *this, ctx};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
    if (!v.rec)
      return;
    describeRecord(ctx, v.rec, k_, true);
    if (v.member) {
      std::string usr = declUsr(v.member);
      for (size_t i = 0; i < k_.members.size(); ++i)
        if (k_.members[i].usr == usr)
          k_.at = static_cast<int>(i);
    }
  }

private:
  Klass &k_;
  unsigned offset_;
};

// ---------------------------------------------------------------------------
// What the candidates say about the class

struct Place {
  std::string usr, path;
  unsigned line = 0;
};

struct Seen {
  std::vector<std::pair<std::string, Def>> defs; // member usr → its out-of-line definition
  std::vector<Place> inits;                      // constructors' initializers of members
  std::vector<Klass> derived;                    // direct derived classes
  std::vector<Place> throughClass;               // members used on an object of the class itself
  struct Use {
    std::string file, path, usr;
    unsigned at = 0, line = 0;
    std::string refuse; // why it cannot be rewritten
  };
  std::vector<Use> uses; // uses of moving members outside the moving bodies
};

class Collect : public clang::ASTConsumer {
public:
  Collect(const Klass &k, Seen &out, const std::set<std::string> &moving) : k_(k), out_(out), moving_(moving) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct V : clang::RecursiveASTVisitor<V> {
      Collect &self;
      clang::ASTContext &ctx;
      std::vector<std::string> bodies; // the functions we are in
      bool TraverseDecl(clang::Decl *d) {
        const auto *f = llvm::dyn_cast_or_null<clang::FunctionDecl>(d);
        if (f)
          bodies.push_back(declUsr(f->getCanonicalDecl()));
        bool r = clang::RecursiveASTVisitor<V>::TraverseDecl(d);
        if (f)
          bodies.pop_back();
        return r;
      }
      bool inMoving() {
        return std::any_of(bodies.begin(), bodies.end(), [&](const std::string &u) { return self.moving_.count(u); });
      }
      void use(const clang::NamedDecl *d, clang::SourceLocation loc, std::string refuse) {
        std::string usr = declUsr(d);
        if (!self.moving_.count(usr) || inMoving())
          return;
        const clang::SourceManager &sm = ctx.getSourceManager();
        Seen::Use u;
        u.usr = usr;
        u.line = sm.getPresumedLineNumber(sm.getFileLoc(loc));
        u.path = pathOf(sm, loc);
        if (loc.isMacroID())
          refuse = "it is used in a macro";
        else if (auto at = mv::placeOf(sm, loc)) {
          u.file = at->first;
          u.at = at->second;
        }
        u.refuse = refuse;
        self.out_.uses.push_back(std::move(u));
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        if (ours(r->getDecl()->getDeclContext()))
          use(r->getDecl(), r->getLocation(), "its member pointer is taken");
        return true;
      }
      bool ours(const clang::DeclContext *dc) {
        const auto *r = llvm::dyn_cast_or_null<clang::CXXRecordDecl>(dc);
        return r && declUsr(r) == self.k_.usr;
      }
      void place(std::vector<Place> &to, const std::string &usr, clang::SourceLocation loc) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        to.push_back({usr, pathOf(sm, loc), sm.getPresumedLineNumber(sm.getFileLoc(loc))});
      }
      void def(const clang::DeclaratorDecl *d, const clang::Stmt *body) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        auto name = mv::placeOf(sm, d->getLocation());
        auto s = spanOf(d, ctx);
        if (!name || !s || name->first != s->file)
          return;
        Def df;
        df.file = s->file;
        df.path = pathOf(sm, d->getLocation());
        df.nameAt = name->second;
        df.line = sm.getPresumedLineNumber(sm.getFileLoc(d->getLocation()));
        std::string text = sm.getBufferData(sm.getFileID(sm.getFileLoc(d->getLocation()))).str();
        // `C::` right before the name.
        unsigned q = df.nameAt;
        while (q > 0 && std::isspace(static_cast<unsigned char>(text[q - 1])))
          --q;
        if (q < 2 || text.compare(q - 2, 2, "::") != 0)
          return;
        q -= 2;
        while (q > 0 && std::isspace(static_cast<unsigned char>(text[q - 1])))
          --q;
        unsigned e = q;
        while (q > 0 && (std::isalnum(static_cast<unsigned char>(text[q - 1])) || text[q - 1] == '_'))
          --q;
        if (text.compare(q, e - q, self.k_.name) != 0 || e - q != self.k_.name.size())
          return;
        df.qualBegin = q;
        auto [wb, we] = mv::wholeLines(text, s->begin, s->end);
        df.begin = wb;
        df.end = we;
        df.uses = usesIn(body, self.k_.usr);
        self.out_.defs.push_back({declUsr(d), std::move(df)});
      }
      bool VisitFunctionDecl(clang::FunctionDecl *f) {
        const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(f);
        if (!m || !ours(m->getParent()))
          return true;
        if (m->isOutOfLine() && m->doesThisDeclarationHaveABody())
          def(m, m->getBody());
        if (const auto *c = llvm::dyn_cast<clang::CXXConstructorDecl>(m); c && c->doesThisDeclarationHaveABody())
          for (const clang::CXXCtorInitializer *init : c->inits())
            if (init->isWritten() && init->getMember())
              place(self.out_.inits, declUsr(init->getMember()), init->getMemberLocation());
        return true;
      }
      bool VisitVarDecl(clang::VarDecl *v) {
        if (v->isStaticDataMember() && v->isOutOfLine() && ours(v->getDeclContext()))
          def(v, nullptr);
        return true;
      }
      bool VisitCXXRecordDecl(clang::CXXRecordDecl *r) {
        if (!r->isThisDeclarationADefinition() || !r->getIdentifier())
          return true;
        for (const clang::CXXBaseSpecifier &bs : r->bases())
          if (const auto *br = bs.getType()->getAsCXXRecordDecl(); br && declUsr(br) == self.k_.usr) {
            Klass d;
            describeRecord(ctx, r, d, false);
            self.out_.derived.push_back(std::move(d));
          }
        return true;
      }
      bool VisitMemberExpr(clang::MemberExpr *e) {
        if (!ours(e->getMemberDecl()->getDeclContext()))
          return true;
        use(e->getMemberDecl(), e->getMemberLoc(), e->hasQualifier() ? "it is named with its class" : "");
        // Its own members' uses through `this` are the class's business.
        const clang::Expr *base = e->getBase()->IgnoreParenImpCasts();
        if (llvm::isa<clang::CXXThisExpr>(base))
          return true;
        clang::QualType t = base->getType();
        if (e->isArrow() && t->isPointerType())
          t = t->getPointeeType();
        if (ours(t->getAsCXXRecordDecl()))
          place(self.out_.throughClass, declUsr(e->getMemberDecl()), e->getMemberLoc());
        return true;
      }
    } v{{}, *this, ctx};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
  }

private:
  const Klass &k_;
  Seen &out_;
  const std::set<std::string> &moving_;
};

/// `text` without the leading words in `drop`.
std::string withoutWords(std::string text, std::initializer_list<const char *> drop) {
  for (;;) {
    llvm::StringRef t = llvm::StringRef(text).ltrim();
    bool any = false;
    for (const char *d : drop) {
      llvm::StringRef w(d);
      if (t.starts_with(w) && t.size() > w.size() && std::isspace(static_cast<unsigned char>(t[w.size()]))) {
        text = t.drop_front(w.size()).ltrim().str();
        any = true;
      }
    }
    if (!any)
      return t.str();
  }
}

/// `virtual` in front of a declaration, after its leading attributes.
std::string asVirtual(const std::string &decl) {
  std::string d = withoutWords(decl, {"virtual", "inline", "explicit"});
  size_t at = 0;
  while (d.compare(at, 2, "[[") == 0) {
    size_t e = d.find("]]", at);
    if (e == std::string::npos)
      break;
    at = e + 2;
    while (at < d.size() && d[at] == ' ')
      ++at;
  }
  return d.substr(0, at) + "virtual " + d.substr(at);
}

} // namespace

// ---------------------------------------------------------------------------

namespace {

struct Context {
  std::vector<Overlay> overlays;
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  std::vector<Task> tasks;
  std::vector<std::string> files;
  Klass k;
};

llvm::Expected<std::unique_ptr<Context>> load(Engine &engine, const json::Object &params,
                                              const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto c = std::make_unique<Context>();
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  if (file.empty() || !offset)
    return fail("class/* needs file and offset");
  c->overlays = parseOverlays(params);
  auto tasks = tasksFor(engine, params, c->fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return fail("no configuration to parse in");
  c->tasks = std::move(*tasks);
  run(c->tasks.front(), file, c->overlays,
      [&] { return std::make_unique<ClassAt>(c->k, static_cast<unsigned>(*offset)); });
  if (cancelled)
    return fail("cancelled");
  if (!c->k.found)
    return fail("Place the cursor on the name of a class or one of its members.");
  if (!c->k.refuse.empty())
    return fail("Cannot change '" + c->k.name + "': " + c->k.refuse + ".");
  c->files.push_back(file);
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto s = v.getAsString())
        if (std::none_of(c->files.begin(), c->files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*s); }))
          c->files.push_back(s->str());
  if (std::none_of(c->files.begin(), c->files.end(), [&](const std::string &x) { return fileKey(x) == c->k.file; }))
    c->files.push_back(c->k.path);
  return c;
}

} // namespace

llvm::Expected<json::Value> describeClass(Engine &engine, const json::Object &params,
                                          const std::atomic<bool> &cancelled) {
  auto c = load(engine, params, cancelled);
  if (!c)
    return c.takeError();
  const Klass &k = (*c)->k;
  json::Array members, bases;
  for (const Member &m : k.members)
    members.push_back(json::Object{{"name", m.name},
                                   {"kind", m.kind},
                                   {"access", label(m.access)},
                                   {"signature", m.signature},
                                   {"virtual", m.isVirtual},
                                   {"static", m.isStatic}});
  for (const Klass::Base &b : k.bases)
    bases.push_back(json::Object{{"name", b.name}, {"inProject", b.inProject}});
  return json::Object{{"name", k.name},       {"qualifiedName", k.qualified}, {"at", k.at},
                      {"members", std::move(members)}, {"bases", std::move(bases)}};
}

llvm::Expected<json::Value> planClass(Engine &engine, const json::Object &params, const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto loaded = load(engine, params, cancelled);
  if (!loaded)
    return loaded.takeError();
  Context &c = **loaded;
  Klass &k = c.k;
  std::string mode = params.getString("mode").value_or("").str();
  std::string name = llvm::StringRef(params.getString("name").value_or("")).trim().str();

  // The members chosen.
  std::vector<size_t> chosen;
  if (const json::Array *ms = params.getArray("members"))
    for (const json::Value &v : *ms) {
      auto i = v.getAsInteger();
      if (!i || *i < 0 || static_cast<size_t>(*i) >= k.members.size())
        return fail("a member index is out of range");
      if (std::find(chosen.begin(), chosen.end(), static_cast<size_t>(*i)) == chosen.end())
        chosen.push_back(static_cast<size_t>(*i));
    }
  std::sort(chosen.begin(), chosen.end());
  if (chosen.empty())
    return fail("Choose the members.");
  for (size_t i : chosen) {
    const Member &m = k.members[i];
    if (!m.refuse.empty())
      return fail("Cannot move '" + m.name + "': " + m.refuse + ".");
    if (m.kind == "constructor" || m.kind == "destructor" || m.kind == "type" || m.kind == "other")
      return fail("'" + m.name + "' is a " + m.kind + ": only data members and member functions are offered.");
  }
  if ((mode == "extractInterface" || mode == "extractSuperclass" || mode == "extractClass") && !isIdent(name))
    return fail("'" + name + "' is not a class name.");
  if (!name.empty() && k.names.count(name))
    return fail("'" + k.name + "' has a member named '" + name + "'.");

  std::set<std::string> moving;
  for (size_t i : chosen)
    moving.insert(k.members[i].usr);

  // Every candidate, in every configuration.
  const size_t nf = c.files.size();
  std::vector<Seen> seen(c.tasks.size() * nf);
  std::vector<std::vector<Error>> before(seen.size());
  parallel(
      seen.size(),
      [&](size_t i) {
        before[i] = run(c.tasks[i / nf], c.files[i % nf], c.overlays,
                        [&] { return std::make_unique<Collect>(k, seen[i], moving); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  std::set<std::pair<std::string, unsigned>> defSeen;
  std::map<std::string, const Klass *> derived;
  std::vector<Place> inits, throughClass;
  std::map<std::pair<std::string, unsigned>, Seen::Use> uses;
  for (const Seen &s : seen) {
    for (const auto &[usr, d] : s.defs)
      if (defSeen.insert({d.file, d.nameAt}).second)
        for (Member &m : k.members)
          if (m.usr == usr)
            m.defs.push_back(d);
    for (const Klass &d : s.derived)
      derived.emplace(d.usr, &d);
    inits.insert(inits.end(), s.inits.begin(), s.inits.end());
    throughClass.insert(throughClass.end(), s.throughClass.begin(), s.throughClass.end());
    for (const Seen::Use &u : s.uses)
      uses.emplace(std::make_pair(u.file.empty() ? u.path + ":" + std::to_string(u.line) : u.file, u.at), u);
  }

  json::Array notes;
  std::set<std::string> said;
  auto blocker = [&](const std::string &code, const std::string &msg, const std::string &path) {
    if (said.insert(msg).second)
      notes.push_back(note(code, "blocker", msg, path));
  };
  mv::Plan p;
  std::map<std::string, std::string> texts;
  auto textOf = [&](const std::string &key, const std::string &path) -> const std::string & {
    auto it = texts.find(key);
    if (it == texts.end()) {
      it = texts.emplace(key, fileText(c.overlays, path)).first;
      p.file(path, it->second);
    }
    return it->second;
  };
  const std::string &text = textOf(k.file, k.path);
  auto memberText = [&](const Member &m) {
    std::string t = text.substr(m.begin, m.end - m.begin);
    if (t.empty() || t.back() != '\n')
      t += "\n";
    return t;
  };
  // Members that move must not use members that stay.
  auto staysBehind = [&](const std::set<std::string> &keep, const std::string &to) {
    for (size_t i : chosen) {
      const Member &m = k.members[i];
      std::set<std::string> uses = m.uses;
      for (const Def &d : m.defs)
        uses.insert(d.uses.begin(), d.uses.end());
      for (const std::string &u : uses)
        if (!moving.count(u) && keep.count(u))
          for (const Member &o : k.members)
            if (o.usr == u)
              blocker("staysBehind",
                      "'" + m.name + "' uses '" + o.name + "', which stays in '" + k.name + "' and is not in '" + to +
                          "'; move it too.",
                      k.path);
    }
  };
  auto ctorInits = [&](const std::string &to) {
    for (const Place &pl : inits)
      if (moving.count(pl.usr))
        for (const Member &o : k.members)
          if (o.usr == pl.usr && o.kind == "field")
            blocker("ctorInit",
                    "A constructor of '" + k.name + "' initializes '" + o.name + "' (" + where(pl.path, pl.line) +
                        "), which moves to '" + to + "'; give it a default member initializer instead.",
                    pl.path);
  };
  // Moved members, grouped under access labels (private ones protected).
  auto block = [&](const std::string &indent, clang::AccessSpecifier start, bool toProtected) {
    std::string out;
    clang::AccessSpecifier cur = start;
    for (size_t i : chosen) {
      const Member &m = k.members[i];
      clang::AccessSpecifier a = toProtected && m.access == clang::AS_private ? clang::AS_protected : m.access;
      if (a != cur)
        out += indent + label(a) + ":\n";
      cur = a;
      out += memberText(m);
    }
    return out;
  };
  auto requalify = [&](const Member &m, const std::string &to) {
    for (const Def &d : m.defs) {
      textOf(d.file, d.path);
      p.add(d.path, {d.qualBegin, d.nameAt - 2 - d.qualBegin, to});
    }
  };
  auto removeMember = [&](const Member &m) { p.add(k.path, {m.begin, m.end - m.begin, ""}); };
  auto addBase = [&](const std::string &base) {
    p.add(k.path, {k.baseAt, 0, (k.hasBases ? ", public " : " : public ") + base});
  };

  std::string kind = "class", title;
  if (mode == "extractInterface") {
    std::string decls;
    for (size_t i : chosen) {
      const Member &m = k.members[i];
      if (m.kind != "method" || m.isStatic || m.access != clang::AS_public || !m.overrideAt)
        return fail("'" + m.name + "' is not a public member function: an interface declares those only.");
      std::string decl = text.substr(m.spanBegin, m.overrideAt - m.spanBegin);
      decls += k.indent + "  " + asVirtual(decl) + " = 0;\n";
      if (!m.hasOverride)
        p.add(k.path, {m.overrideAt, 0, " override"});
    }
    std::string iface = k.indent + "class " + name + " {\n" + k.indent + "public:\n" + k.indent + "  virtual ~" + name +
                        "() = default;\n" + decls + k.indent + "};\n\n";
    p.add(k.path, {k.topBegin, 0, iface});
    addBase(name);
    title = "Extract interface '" + name + "' from '" + k.name + "'";
  } else if (mode == "extractSuperclass") {
    std::set<std::string> keep;
    for (const Member &m : k.members)
      keep.insert(m.usr);
    staysBehind(keep, name);
    ctorInits(name);
    std::string cls = k.indent + "class " + name + " {\n" + block(k.indent, clang::AS_private, true) + k.indent + "};\n\n";
    p.add(k.path, {k.topBegin, 0, cls});
    addBase(name);
    for (size_t i : chosen) {
      removeMember(k.members[i]);
      requalify(k.members[i], name);
    }
    title = "Extract superclass '" + name + "' from '" + k.name + "'";
  } else if (mode == "pullUp") {
    std::string baseName = llvm::StringRef(params.getString("base").value_or("")).trim().str();
    const Klass *b = nullptr;
    for (const Klass &bk : k.baseClasses)
      if (bk.name == baseName || (baseName.empty() && k.baseClasses.size() == 1))
        b = &bk;
    if (!b)
      return fail(k.baseClasses.empty() ? "'" + k.name + "' has no base class defined in the project."
                                         : "Name the base class to pull up to.");
    if (!b->refuse.empty())
      return fail("Cannot change '" + b->name + "': " + b->refuse + ".");
    for (size_t i : chosen)
      if (b->names.count(k.members[i].name))
        return fail("'" + b->name + "' has a member named '" + k.members[i].name + "' already.");
    std::set<std::string> keep;
    for (const Member &m : k.members)
      keep.insert(m.usr);
    staysBehind(keep, b->name);
    ctorInits(b->name);
    textOf(b->file, b->path);
    std::string moved = block(b->indent, b->endAccess, true);
    p.add(b->path, {b->close, 0, b->closeOwnLine ? moved : "\n" + moved});
    for (size_t i : chosen) {
      removeMember(k.members[i]);
      requalify(k.members[i], b->name);
    }
    title = "Pull members of '" + k.name + "' up to '" + b->name + "'";
  } else if (mode == "pushDown") {
    if (derived.empty())
      return fail("No class derives from '" + k.name + "' in the files searched.");
    for (size_t i : chosen) {
      const Member &m = k.members[i];
      if (!m.isVirtual)
        for (const Place &pl : throughClass)
          if (pl.usr == m.usr)
            blocker("usedThroughBase",
                    "'" + m.name + "' is used through '" + k.name + "' at " + where(pl.path, pl.line) +
                        "; after pushing it down, '" + k.name + "' has no such member.",
                    pl.path);
    }
    // Members that stay must not use members that go down.
    for (size_t j = 0; j < k.members.size(); ++j) {
      const Member &o = k.members[j];
      if (std::find(chosen.begin(), chosen.end(), j) != chosen.end())
        continue;
      std::set<std::string> uses = o.uses;
      for (const Def &d : o.defs)
        uses.insert(d.uses.begin(), d.uses.end());
      for (size_t i : chosen) {
        const Member &m = k.members[i];
        if (!m.isVirtual && uses.count(m.usr))
          blocker("usedThroughBase",
                  "'" + o.name + "', which stays in '" + k.name + "', uses '" + m.name + "'; push it down too.",
                  k.path);
      }
    }
    for (const auto &[usr, d] : derived) {
      if (!d->refuse.empty()) {
        blocker("derived", "Cannot change '" + d->name + "': " + d->refuse + ".", d->path);
        continue;
      }
      textOf(d->file, d->path);
      std::string moved;
      clang::AccessSpecifier cur = d->endAccess;
      for (size_t i : chosen) {
        const Member &m = k.members[i];
        if (d->names.count(m.name)) {
          if (m.kind == "field")
            blocker("clash", "'" + d->name + "' has a member named '" + m.name + "' already.", d->path);
          continue; // its own override stays
        }
        if (m.access != cur)
          moved += d->indent + label(m.access) + ":\n";
        cur = m.access;
        std::string t = memberText(m);
        if (m.isPure)
          continue;
        if (m.isVirtual && !m.hasOverride && m.overrideAt) {
          // The copy overrides what stays in the base.
          std::string decl = withoutWords(text.substr(m.spanBegin, m.overrideAt - m.spanBegin), {"virtual"});
          t = text.substr(m.begin, m.spanBegin - m.begin) + decl + " override" +
              text.substr(m.overrideAt, m.end - m.overrideAt);
        }
        moved += t;
        for (const Def &df : m.defs) {
          const std::string &dt = textOf(df.file, df.path);
          std::string copy = dt.substr(df.begin, df.qualBegin - df.begin) + d->name + "::" +
                             dt.substr(df.nameAt, df.end - df.nameAt);
          p.add(df.path, {df.end, 0, (dt.compare(df.end - 1, 1, "\n") == 0 ? "\n" : "\n\n") + copy});
        }
      }
      if (!moved.empty())
        p.add(d->path, {d->close, 0, d->closeOwnLine ? moved : "\n" + moved});
    }
    for (size_t i : chosen) {
      const Member &m = k.members[i];
      if (m.isVirtual) {
        // A pure declaration stays: calls through the base still work.
        if (!m.isPure && m.overrideAt) {
          std::string decl = asVirtual(text.substr(m.spanBegin, m.overrideAt - m.spanBegin));
          unsigned e = m.spanEnd;
          while (e < text.size() && (text[e] == ' ' || text[e] == '\t'))
            ++e;
          if (e < text.size() && text[e] == ';')
            ++e;
          p.add(k.path, {m.spanBegin, e - m.spanBegin, decl + " = 0;"});
        }
      } else {
        removeMember(m);
      }
      for (const Def &df : m.defs)
        p.add(df.path, {df.begin, df.end - df.begin, ""});
    }
    title = "Push members of '" + k.name + "' down";
  } else if (mode == "extractClass") {
    std::string field = llvm::StringRef(params.getString("field").value_or("")).trim().str();
    if (!isIdent(field))
      return fail("'" + field + "' is not a name for the new data member.");
    if (k.names.count(field))
      return fail("'" + k.name + "' has a member named '" + field + "' already.");
    if (field == name)
      return fail("The class and the data member need different names.");
    for (size_t i : chosen) {
      const Member &m = k.members[i];
      if (m.isStatic || m.isVirtual)
        return fail("'" + m.name + "' is " + (m.isStatic ? "static" : "virtual") +
                    ": extract class moves data members and the member functions that use only them.");
    }
    std::set<std::string> keep;
    for (const Member &m : k.members)
      keep.insert(m.usr);
    staysBehind(keep, name);
    ctorInits(name);
    std::string body;
    for (size_t i : chosen)
      body += memberText(k.members[i]);
    p.add(k.path, {k.topBegin, 0, k.indent + "class " + name + " {\n" + k.indent + "public:\n" + body + k.indent + "};\n\n"});
    const Member &first = k.members[chosen.front()];
    std::string in = indentOf(text, first.spanBegin);
    p.add(k.path, {first.begin, first.end - first.begin,
                   text.substr(first.begin, first.spanBegin - first.begin - in.size()) + in + name + " " + field + ";\n"});
    for (size_t i : chosen) {
      if (i != chosen.front())
        removeMember(k.members[i]);
      requalify(k.members[i], name);
    }
    for (const auto &[key, u] : uses) {
      std::string what;
      for (const Member &m : k.members)
        if (m.usr == u.usr)
          what = m.name;
      if (!u.refuse.empty() || u.file.empty()) {
        blocker("use", "'" + what + "' at " + where(u.path, u.line) + " cannot go through '" + field + "': " +
                           (u.refuse.empty() ? "it is written in a macro" : u.refuse) + ".",
                u.path);
        continue;
      }
      textOf(u.file, u.path);
      p.add(u.path, {u.at, 0, field + "."});
    }
    title = "Extract class '" + name + "' from '" + k.name + "'";
  } else {
    return fail("Unknown mode '" + mode + "'.");
  }

  // The edits, and every candidate parsed again in every configuration.
  json::Array edits;
  std::vector<Overlay> after = c.overlays;
  for (auto &[key, cs] : p.changes) {
    std::stable_sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) { return a.offset < b.offset; });
    for (size_t i = 1; i < cs.size(); ++i)
      if (cs[i].offset < cs[i - 1].offset + cs[i - 1].length)
        return fail("internal: overlapping edits in " + p.paths[key]);
    for (const Change &ch : cs)
      edits.push_back(json::Object{{"path", p.paths[key]},
                                   {"offset", static_cast<int64_t>(ch.offset)},
                                   {"length", static_cast<int64_t>(ch.length)},
                                   {"newText", ch.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    // Insertions at one place keep their order: apply from the end.
    std::string out = p.texts[key];
    for (auto it = cs.rbegin(); it != cs.rend(); ++it)
      out.replace(it->offset, it->length, it->text);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({p.paths[key], out});
  }
  std::vector<std::vector<Error>> now(seen.size());
  parallel(
      seen.size(),
      [&](size_t i) {
        now[i] = run(c.tasks[i / nf], c.files[i % nf], after, [] { return std::make_unique<mv::Parse>(); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  json::Array parses;
  std::set<std::string> reported;
  for (size_t i = 0; i < seen.size(); ++i) {
    parses.push_back(json::Object{{"config", c.tasks[i / nf].config},
                                  {"file", c.files[i % nf]},
                                  {"ok", true},
                                  {"errors", static_cast<int64_t>(before[i].size())}});
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[ef, line, msg] : before[i])
      old.insert({ef, msg});
    for (const auto &[ef, line, msg] : now[i]) {
      auto it = old.find({ef, msg});
      if (it != old.end()) {
        old.erase(it);
        continue;
      }
      std::string at = llvm::sys::path::filename(ef).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(at).second)
        notes.push_back(note("newError", "warning", "After the change: " + at, ef));
    }
  }
  if (!reported.empty())
    notes.push_back(
        note("compile", "blocker", "The changed code does not compile (" + *reported.begin() + ").", k.path));
  (void)kind;
  return json::Object{
      {"symbol", json::Object{{"name", k.name}, {"newName", name}, {"kind", "class"}, {"title", title},
                              {"declarations", json::Array{k.path}}}},
      {"edits", std::move(edits)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
      {"creates", json::Array{}},
  };
}

} // namespace opcode
