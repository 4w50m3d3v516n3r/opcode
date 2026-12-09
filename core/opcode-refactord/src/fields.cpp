// Encapsulate field (R2, ADR-024): field/encapsulate.
#include "fields.h"

#include "ast.h"
#include "move_internal.h"

#include <clang/AST/ExprCXX.h>
#include <clang/AST/ParentMapContext.h>
#include <clang/Basic/OperatorKinds.h>
#include <clang/AST/RecursiveASTVisitor.h>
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

// ---------------------------------------------------------------------------
// The field

struct Field {
  bool found = false;
  std::string refuse;
  std::string usr, name, cls, clsUsr, type, file, path, decl, indent;
  bool scalar = true, isConst = false, aggregate = false;
  clang::AccessSpecifier access = clang::AS_public;
  unsigned nameAt = 0, declBegin = 0, lineBegin = 0, lineEnd = 0; // the declaration, its whole lines
  unsigned close = 0;                              // where members go at the end: the `}` line's start
  bool closeOwnLine = true;
  clang::AccessSpecifier endAccess = clang::AS_public;
  std::string memberIndent, classIndent;
  std::set<std::string> members; // the names the class declares
};

std::string where(const std::string &path, unsigned line) {
  return llvm::sys::path::filename(path).str() + ":" + std::to_string(line);
}

class FieldAt : public clang::ASTConsumer {
public:
  FieldAt(Field &f, unsigned offset) : f_(f), offset_(offset) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct V : clang::RecursiveASTVisitor<V> {
      FieldAt &self;
      clang::ASTContext &ctx;
      const clang::FieldDecl *hit = nullptr;
      bool at(clang::SourceLocation loc) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        if (loc.isInvalid() || loc.isMacroID() || !sm.isInMainFile(loc))
          return false;
        unsigned o = sm.getFileOffset(loc);
        unsigned len = clang::Lexer::MeasureTokenLength(loc, sm, ctx.getLangOpts());
        return self.offset_ >= o && self.offset_ <= o + len;
      }
      bool VisitFieldDecl(clang::FieldDecl *d) {
        if (!hit && at(d->getLocation()))
          hit = d;
        return true;
      }
      bool VisitMemberExpr(clang::MemberExpr *m) {
        if (!hit && at(m->getMemberLoc()))
          hit = llvm::dyn_cast<clang::FieldDecl>(m->getMemberDecl());
        return true;
      }
    } v{{}, *this, ctx};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
    if (v.hit)
      describe(ctx, v.hit);
  }

private:
  void describe(clang::ASTContext &ctx, const clang::FieldDecl *d) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    f_.found = true;
    f_.name = d->getName().str();
    f_.usr = declUsr(d);
    const auto *rec = llvm::dyn_cast<clang::CXXRecordDecl>(d->getParent());
    if (!rec || !rec->getIdentifier() || d->getName().empty()) {
      f_.refuse = "it is a member of an unnamed class or union";
      return;
    }
    f_.cls = rec->getName().str();
    f_.clsUsr = declUsr(rec);
    if (rec->isUnion()) {
      f_.refuse = "it is a member of a union";
      return;
    }
    if (rec->getDescribedClassTemplate() || llvm::isa<clang::ClassTemplateSpecializationDecl>(rec) ||
        rec->isDependentContext()) {
      f_.refuse = "it is a member of a class template";
      return;
    }
    if (sm.isInSystemHeader(d->getLocation())) {
      f_.refuse = "it is declared in a system header";
      return;
    }
    clang::QualType t = d->getType();
    if (t->isReferenceType() || t->isArrayType()) {
      f_.refuse = t->isArrayType() ? "it is an array" : "it is a reference";
      return;
    }
    for (const clang::FieldDecl *o : rec->fields())
      if (o != d && o->getBeginLoc() == d->getBeginLoc()) {
        f_.refuse = "it is declared together with '" + o->getName().str() + "'; split the declaration first";
        return;
      }
    f_.scalar = t->isScalarType();
    f_.isConst = t.isConstQualified();
    f_.access = d->getAccess();
    f_.aggregate = rec->isAggregate();
    auto span = spanOf(d, ctx);
    auto name = mv::placeOf(sm, d->getLocation());
    auto close = mv::placeOf(sm, rec->getBraceRange().getEnd());
    auto begin = mv::placeOf(sm, rec->getBeginLoc());
    if (!span || !name || !close || !begin || name->first != span->file || close->first != span->file ||
        begin->first != span->file) {
      f_.refuse = "it is declared in a macro";
      return;
    }
    llvm::SmallString<256> path(sm.getFileEntryRefForID(sm.getFileID(sm.getFileLoc(d->getLocation())))->getName());
    sm.getFileManager().makeAbsolutePath(path);
    f_.path = path.str().str();
    f_.file = span->file;
    f_.nameAt = name->second;
    std::string text = sm.getBufferData(sm.getFileID(sm.getFileLoc(d->getLocation()))).str();
    // The declaration's text to the `;`, and its whole lines.
    unsigned e = span->end;
    while (e < text.size() && (text[e] == ' ' || text[e] == '\t'))
      ++e;
    if (e < text.size() && text[e] == ';')
      ++e;
    f_.lineBegin = lineStartOf(text, span->begin);
    if (!llvm::StringRef(text).slice(f_.lineBegin, span->begin).trim().empty()) {
      f_.refuse = "it shares its line with other code";
      return;
    }
    f_.indent = indentOf(text, span->begin);
    f_.declBegin = span->begin;
    f_.decl = text.substr(span->begin, e - span->begin);
    // The rest of the line: nothing, or a comment that goes with it.
    unsigned after = e;
    while (after < text.size() && (text[after] == ' ' || text[after] == '\t'))
      ++after;
    if (after < text.size() && text[after] != '\n' && text.compare(after, 2, "//") != 0) {
      f_.refuse = "it shares its line with other code";
      return;
    }
    while (after < text.size() && text[after] != '\n')
      ++after;
    f_.lineEnd = after < text.size() ? after + 1 : after;
    std::string type = text.substr(span->begin, name->second - span->begin);
    for (const char *drop : {"mutable "})
      if (size_t k = type.find(drop); k != std::string::npos)
        type.erase(k, std::string(drop).size());
    f_.type = llvm::StringRef(type).trim().str();
    // Where members go at the end of the class.
    f_.closeOwnLine = llvm::StringRef(text).slice(lineStartOf(text, close->second), close->second).trim().empty();
    f_.close = f_.closeOwnLine ? lineStartOf(text, close->second) : close->second;
    f_.classIndent = indentOf(text, begin->second);
    f_.memberIndent = f_.indent;
    clang::AccessSpecifier a = rec->isClass() ? clang::AS_private : clang::AS_public;
    for (const clang::Decl *x : rec->decls()) {
      if (const auto *as = llvm::dyn_cast<clang::AccessSpecDecl>(x))
        a = as->getAccess();
      if (const auto *nd = llvm::dyn_cast<clang::NamedDecl>(x); nd && nd->getIdentifier())
        f_.members.insert(nd->getName().str());
    }
    f_.endAccess = a;
  }

  Field &f_;
  unsigned offset_;
};

// ---------------------------------------------------------------------------
// Its uses

struct Use {
  std::string file, path;
  unsigned at = 0, line = 0; // the member name
  std::string kind;          // read, set, compound, incdec, inClass, or a blocker's code
  std::string op;            // compound: the operator without '='; incdec: "+" or "-"
  unsigned begin = 0, end = 0; // set, compound: [at, rhs end); incdec: the whole expression
  unsigned rhsBegin = 0, rhsEnd = 0;
  bool rhsParens = false;
  std::string base; // "o." or "p->", "" for an implicit this
  std::string why;  // a blocker's message
};

class Uses : public clang::ASTConsumer {
public:
  Uses(const Field &f, std::vector<Use> &out) : f_(f), out_(out) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct V : clang::RecursiveASTVisitor<V> {
      Uses &self;
      clang::ASTContext &ctx;
      std::vector<const clang::DeclContext *> contexts;

      bool TraverseDecl(clang::Decl *d) {
        auto *dc = llvm::dyn_cast_or_null<clang::DeclContext>(d);
        if (dc)
          contexts.push_back(dc);
        bool r = clang::RecursiveASTVisitor<V>::TraverseDecl(d);
        if (dc)
          contexts.pop_back();
        return r;
      }
      bool TraverseConstructorInitializer(clang::CXXCtorInitializer *init) {
        if (init->isWritten() && init->getMember() && declUsr(init->getMember()) == self.f_.usr)
          self.add(ctx, init->getMemberLocation(), "inClass");
        return clang::RecursiveASTVisitor<V>::TraverseConstructorInitializer(init);
      }
      /// In the class, or in one of its members (defined in it or not).
      bool inClass() const {
        for (const clang::DeclContext *dc : contexts) {
          if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(dc); r && declUsr(r) == self.f_.clsUsr)
            return true;
          if (const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(dc); m && declUsr(m->getParent()) == self.f_.clsUsr)
            return true;
        }
        return false;
      }
      bool VisitMemberExpr(clang::MemberExpr *m) {
        if (declUsr(m->getMemberDecl()) != self.f_.usr)
          return true;
        if (inClass() || self.f_.access != clang::AS_public) {
          self.add(ctx, m->getMemberLoc(), "inClass");
          return true;
        }
        self.classify(ctx, m);
        return true;
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        if (declUsr(r->getDecl()) == self.f_.usr)
          if (const auto *u = parent<clang::UnaryOperator>(ctx, r); u && u->getOpcode() == clang::UO_AddrOf)
            self.add(ctx, r->getLocation(), "reference", "A pointer to the member is taken");
        return true;
      }
      bool VisitInitListExpr(clang::InitListExpr *e) {
        if (!self.f_.aggregate || self.f_.access != clang::AS_public || !e->isSyntacticForm())
          return true;
        if (const auto *rec = e->getType()->getAsCXXRecordDecl(); rec && declUsr(rec) == self.f_.clsUsr)
          self.add(ctx, e->getLBraceLoc(), "aggregate",
                   "'" + self.f_.cls + "' is initialized as an aggregate; with a private member it is not one");
        return true;
      }
    } v{{}, *this, ctx, {}};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
  }

private:
  template <typename T> static const T *parent(clang::ASTContext &ctx, const clang::Stmt *s) {
    for (;;) {
      auto ps = ctx.getParents(*s);
      if (ps.empty())
        return nullptr;
      const auto *p = ps[0].get<clang::Stmt>();
      if (!p)
        return nullptr;
      if (llvm::isa<clang::ParenExpr>(p)) {
        s = p;
        continue;
      }
      return llvm::dyn_cast<T>(p);
    }
  }
  /// Whether the value of `e` is not used: its parent is a statement.
  static bool unused(clang::ASTContext &ctx, const clang::Stmt *e) {
    for (;;) {
      auto ps = ctx.getParents(*e);
      if (ps.empty())
        return false;
      const auto *p = ps[0].get<clang::Stmt>();
      if (!p)
        return false;
      if (llvm::isa<clang::ParenExpr, clang::ExprWithCleanups>(p)) {
        e = p;
        continue;
      }
      return !llvm::isa<clang::Expr>(p);
    }
  }

  void add(clang::ASTContext &ctx, clang::SourceLocation loc, const std::string &kind, const std::string &why = {},
           Use u = {}) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    u.kind = kind;
    u.why = why;
    u.line = sm.getPresumedLineNumber(sm.getFileLoc(loc));
    auto p = mv::placeOf(sm, loc);
    if (!p) {
      u.kind = "macro";
      u.why = "The member is used through a macro";
      p = mv::placeOf(sm, sm.getExpansionLoc(loc));
      if (!p)
        return;
    }
    u.file = p->first;
    u.at = p->second;
    llvm::SmallString<256> path(sm.getFileEntryRefForID(sm.getFileID(sm.getFileLoc(loc)))->getName());
    sm.getFileManager().makeAbsolutePath(path);
    u.path = path.str().str();
    out_.push_back(std::move(u));
  }

  void classify(clang::ASTContext &ctx, const clang::MemberExpr *m) {
    Use u;
    if (!m->isImplicitAccess()) {
      auto b = spanOf(m->getBase(), ctx);
      if (!b) {
        add(ctx, m->getMemberLoc(), "macro", "The object is written in a macro");
        return;
      }
      const clang::SourceManager &sm = ctx.getSourceManager();
      llvm::StringRef text = sm.getBufferData(sm.getFileID(sm.getFileLoc(m->getMemberLoc())));
      u.base = text.substr(b->begin, b->end - b->begin).str() + (m->isArrow() ? "->" : ".");
    }
    bool pure = m->isImplicitAccess() || !m->getBase()->HasSideEffects(ctx);
    if (const auto *c = parent<clang::ImplicitCastExpr>(ctx, m); c && c->getCastKind() == clang::CK_LValueToRValue) {
      add(ctx, m->getMemberLoc(), "read", {}, u);
      return;
    }
    // `=` and `op=`, built in or overloaded (a class type).
    const clang::Expr *whole = nullptr, *rhsExpr = nullptr;
    std::string op;
    bool assign = false, incdec = false;
    if (const auto *b = parent<clang::BinaryOperator>(ctx, m); b && b->getLHS()->IgnoreParens() == m) {
      if (!b->isAssignmentOp()) {
        add(ctx, m->getMemberLoc(), "read", {}, u);
        return;
      }
      whole = b;
      rhsExpr = b->getRHS();
      assign = true;
      if (b->isCompoundAssignmentOp())
        op = clang::BinaryOperator::getOpcodeStr(clang::BinaryOperator::getOpForCompoundAssignment(b->getOpcode()))
                 .str();
    } else if (const auto *oc = parent<clang::CXXOperatorCallExpr>(ctx, m);
               oc && oc->getNumArgs() >= 1 && oc->getArg(0)->IgnoreParens() == m) {
      clang::OverloadedOperatorKind k = oc->getOperator();
      if (oc->isAssignmentOp() && oc->getNumArgs() == 2) {
        whole = oc;
        rhsExpr = oc->getArg(1);
        assign = true;
        if (k != clang::OO_Equal) {
          op = clang::getOperatorSpelling(k);
          op.pop_back(); // "+=" → "+"
        }
      } else if (k == clang::OO_PlusPlus || k == clang::OO_MinusMinus) {
        whole = oc;
        incdec = true;
        op = k == clang::OO_PlusPlus ? "+" : "-";
      }
    } else if (const auto *un = parent<clang::UnaryOperator>(ctx, m)) {
      if (un->isIncrementDecrementOp()) {
        whole = un;
        incdec = true;
        op = un->isIncrementOp() ? "+" : "-";
      } else if (un->getOpcode() == clang::UO_AddrOf) {
        add(ctx, m->getMemberLoc(), "reference", "Its address is taken");
        return;
      }
    }
    if (assign || incdec) {
      if (!unused(ctx, whole)) {
        add(ctx, m->getMemberLoc(), "usedValue",
            incdec ? "The value of an increment of it is used" : "The value of an assignment to it is used");
        return;
      }
      if ((incdec || !op.empty()) && !pure) {
        add(ctx, m->getMemberLoc(), "sideEffects", "The object has side effects and would be evaluated twice");
        return;
      }
      if (incdec) {
        auto w = spanOf(whole, ctx);
        if (!w) {
          add(ctx, m->getMemberLoc(), "macro", "It is incremented in a macro");
          return;
        }
        u.begin = w->begin;
        u.end = w->end;
        u.op = op;
        add(ctx, m->getMemberLoc(), "incdec", {}, u);
        return;
      }
      auto rhs = spanOf(rhsExpr, ctx);
      if (!rhs) {
        add(ctx, m->getMemberLoc(), "macro", "The value assigned is written in a macro");
        return;
      }
      u.rhsBegin = rhs->begin;
      u.rhsEnd = rhs->end;
      u.end = rhs->end;
      u.op = op;
      u.rhsParens = precedence(rhsExpr) < 16;
      add(ctx, m->getMemberLoc(), op.empty() ? "set" : "compound", {}, u);
      return;
    }
    if (mayWrite(ctx, m)) {
      add(ctx, m->getMemberLoc(), "reference", "It may be changed there (a non-const reference or member call)");
      return;
    }
    add(ctx, m->getMemberLoc(), "read", {}, u);
  }

  const Field &f_;
  std::vector<Use> &out_;
};

} // namespace

llvm::Expected<json::Value> planEncapsulateField(Engine &engine, const json::Object &params,
                                                 const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  if (file.empty() || !offset)
    return fail("field/encapsulate needs file and offset");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto tasks = tasksFor(engine, params, fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return fail("no configuration to parse in");

  Field f;
  run(tasks->front(), file, overlays, [&] { return std::make_unique<FieldAt>(f, static_cast<unsigned>(*offset)); });
  if (cancelled)
    return fail("cancelled");
  if (!f.found)
    return fail("Place the cursor on a data member (its declaration or a use) to encapsulate it.");
  if (!f.refuse.empty())
    return fail("Cannot encapsulate '" + f.name + "': " + f.refuse + ".");

  std::string getter = llvm::StringRef(params.getString("getter").value_or("")).trim().str();
  std::string setter = llvm::StringRef(params.getString("setter").value_or("")).trim().str();
  std::string field = llvm::StringRef(params.getString("field").value_or(f.name)).trim().str();
  if (field.empty())
    field = f.name;
  if (!isIdent(getter))
    return fail("'" + getter + "' is not a name for the getter.");
  if (!setter.empty() && !isIdent(setter))
    return fail("'" + setter + "' is not a name for the setter.");
  if (!isIdent(field))
    return fail("'" + field + "' is not a name for the field.");
  if (getter == field || setter == field || getter == setter)
    return fail("The getter, the setter and the field need three different names; rename the field (like " + f.name +
                "_) or name the getter get" + std::string(1, static_cast<char>(std::toupper(f.name[0]))) +
                f.name.substr(1) + ".");
  if (f.isConst && !setter.empty())
    return fail("'" + f.name + "' is const: it has no setter.");
  for (const std::string &n : {getter, setter, field})
    if (!n.empty() && n != f.name && f.members.count(n))
      return fail("'" + f.cls + "' has a member named '" + n + "' already.");
  bool rename = field != f.name;

  // Every candidate in every configuration.
  std::vector<std::string> files{file};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto s = v.getAsString())
        if (std::none_of(files.begin(), files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*s); }))
          files.push_back(s->str());
  if (std::none_of(files.begin(), files.end(), [&](const std::string &x) { return fileKey(x) == f.file; }))
    files.push_back(f.path);
  const size_t nf = files.size();
  std::vector<std::vector<Use>> found(tasks->size() * nf);
  std::vector<std::vector<Error>> before(found.size());
  parallel(
      found.size(),
      [&](size_t k) {
        before[k] = run((*tasks)[k / nf], files[k % nf], overlays,
                        [&] { return std::make_unique<Uses>(f, found[k]); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  std::map<std::pair<std::string, unsigned>, Use> uses; // once per place
  for (auto &list : found)
    for (Use &u : list)
      uses.emplace(std::make_pair(u.file, u.at), std::move(u));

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
      it = texts.emplace(key, fileText(overlays, path)).first;
      p.file(path, it->second);
    }
    return it->second;
  };

  // The class: the accessors, and the field moved to a private part.
  textOf(f.file, f.path);
  std::string in = f.memberIndent;
  std::string param = field == "value" ? "newValue" : "value";
  std::string accessors = in + (f.scalar ? f.type + " " : "const " + f.type + " &") + getter + "() const { return " +
                          field + "; }\n";
  if (!setter.empty())
    accessors += in + "void " + setter + "(" + (f.scalar ? f.type + " " : "const " + f.type + " &") + param + ") { " +
                 field + " = " + param + "; }\n";
  std::string decl = f.decl;
  if (rename)
    decl.replace(f.nameAt - f.declBegin, f.name.size(), field);
  bool fieldLeaves = f.access == clang::AS_public;
  auto label = [&](const char *access) { return f.classIndent + access + ":\n"; };
  if (fieldLeaves) {
    p.add(f.path, {f.lineBegin, f.lineEnd - f.lineBegin, accessors});
    std::string tail = (f.endAccess == clang::AS_private ? "" : label("private")) + in + decl + "\n";
    p.add(f.path, {f.close, 0, f.closeOwnLine ? tail : "\n" + tail});
  } else {
    if (rename)
      p.add(f.path, {f.nameAt, static_cast<unsigned>(f.name.size()), field});
    std::string tail = (f.endAccess == clang::AS_public ? "" : label("public")) + accessors;
    p.add(f.path, {f.close, 0, f.closeOwnLine ? tail : "\n" + tail});
  }

  // The uses.
  std::set<std::pair<std::string, unsigned>> absorbed;
  for (const auto &[place, u] : uses)
    if (u.kind == "set" || u.kind == "compound")
      for (const auto &[other, o] : uses)
        if (other.first == u.file && o.at >= u.rhsBegin && o.at < u.rhsEnd)
          absorbed.insert(other);
  const std::string readText = getter + "()";
  for (const auto &[place, u] : uses) {
    if (absorbed.count(place) && uses.at(place).kind == "read")
      continue;
    const std::string &text = textOf(u.file, u.path);
    if (u.kind == "inClass") {
      if (rename && !(u.file == f.file && u.at == f.nameAt))
        p.add(u.path, {u.at, static_cast<unsigned>(f.name.size()), field});
      continue;
    }
    if (u.kind == "read") {
      p.add(u.path, {u.at, static_cast<unsigned>(f.name.size()), readText});
      continue;
    }
    if (u.kind == "set" || u.kind == "compound") {
      // The value with the reads inside it rewritten.
      std::string rhs;
      unsigned at = u.rhsBegin;
      bool nested = false;
      for (const auto &[other, o] : uses)
        if (other.first == u.file && o.at >= u.rhsBegin && o.at < u.rhsEnd) {
          if (o.kind != "read") {
            nested = true;
            break;
          }
          rhs += text.substr(at, o.at - at) + readText;
          at = o.at + static_cast<unsigned>(f.name.size());
        }
      if (nested) {
        blocker("usedValue", "The value assigned to '" + f.name + "' at " + where(u.path, u.line) +
                                 " changes it too; split the statement first.",
                u.path);
        continue;
      }
      rhs += text.substr(at, u.rhsEnd - at);
      if (setter.empty()) {
        blocker("assign", "'" + f.name + "' is assigned at " + where(u.path, u.line) + ", and there is no setter.",
                u.path);
        continue;
      }
      std::string value =
          u.kind == "set" ? rhs : u.base + getter + "() " + u.op + " " + (u.rhsParens ? "(" + rhs + ")" : rhs);
      p.add(u.path, {u.at, u.end - u.at, setter + "(" + value + ")"});
      continue;
    }
    if (u.kind == "incdec") {
      if (setter.empty()) {
        blocker("assign", "'" + f.name + "' is changed at " + where(u.path, u.line) + ", and there is no setter.",
                u.path);
        continue;
      }
      p.add(u.path, {u.begin, u.end - u.begin,
                     u.base + setter + "(" + u.base + getter + "() " + u.op + " 1)"});
      continue;
    }
    blocker(u.kind, u.why + " at " + where(u.path, u.line) + ": it cannot go through the accessors. Change it by hand.",
            u.path);
  }

  // The edits, and every candidate parsed again in every configuration.
  json::Array edits;
  std::vector<Overlay> after = overlays;
  for (auto &[key, cs] : p.changes) {
    std::sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) { return a.offset < b.offset; });
    for (size_t k = 1; k < cs.size(); ++k)
      if (cs[k].offset < cs[k - 1].offset + cs[k - 1].length)
        return fail("internal: overlapping edits in " + p.paths[key]);
    for (const Change &c : cs)
      edits.push_back(json::Object{{"path", p.paths[key]},
                                   {"offset", static_cast<int64_t>(c.offset)},
                                   {"length", static_cast<int64_t>(c.length)},
                                   {"newText", c.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    std::string out = mv::applyChanges(p.texts[key], cs);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({p.paths[key], out});
  }
  std::vector<std::vector<Error>> now(found.size());
  parallel(
      found.size(),
      [&](size_t k) {
        now[k] = run((*tasks)[k / nf], files[k % nf], after, [] { return std::make_unique<mv::Parse>(); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  json::Array parses;
  std::set<std::string> reported;
  for (size_t k = 0; k < found.size(); ++k) {
    parses.push_back(json::Object{{"config", (*tasks)[k / nf].config},
                                  {"file", files[k % nf]},
                                  {"ok", true},
                                  {"errors", static_cast<int64_t>(before[k].size())}});
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[ef, line, msg] : before[k])
      old.insert({ef, msg});
    for (const auto &[ef, line, msg] : now[k]) {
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
        note("compile", "blocker", "The changed code does not compile (" + *reported.begin() + ").", f.path));
  return json::Object{
      {"symbol", json::Object{{"name", f.name}, {"newName", rename ? field : ""}, {"kind", "field"},
                              {"declarations", json::Array{f.path}}}},
      {"edits", std::move(edits)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
      {"creates", json::Array{}},
  };
}

} // namespace opcode
