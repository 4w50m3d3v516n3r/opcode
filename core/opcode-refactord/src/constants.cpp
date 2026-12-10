// Named constants and macros (R2, ADR-025).
#include "constants.h"

#include "ast.h"
#include "move_internal.h"
#include "recheck.h"

#include <clang/AST/RecursiveASTVisitor.h>
#include <clang/AST/ParentMapContext.h>
#include <clang/AST/RawCommentList.h>
#include <clang/AST/StmtCXX.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Lex/Lexer.h>
#include <clang/Lex/MacroArgs.h>
#include <clang/Lex/MacroInfo.h>
#include <clang/Lex/PPCallbacks.h>
#include <clang/Lex/Preprocessor.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;

namespace {

std::string where(const clang::SourceManager &sm, clang::SourceLocation loc) {
  clang::PresumedLoc p = sm.getPresumedLoc(sm.getFileLoc(loc));
  if (p.isInvalid())
    return "?";
  return llvm::sys::path::filename(p.getFilename()).str() + ":" + std::to_string(p.getLine());
}

/// A literal written in the main file.
struct Site {
  std::string key;          // same type and value: equal
  unsigned begin = 0, end = 0;
  unsigned top = 0;         // where a declaration before its top-level declaration goes
  std::string indent;       // that declaration's indent
  int fn = -1;              // the outermost function around it (its begin), or -1
  const void *scope = nullptr; // the namespace (or file) its top-level declaration is in
  unsigned outer = 0;       // the same before the file-level declaration around it
  bool needsConstant = false; // where C needs a constant expression
};

struct Literals {
  std::vector<Site> sites;
  int at = -1; // the literal at the cursor
  std::string type, text, refuse;
  bool isString = false, isInteger = false, cxx = false, cxx11 = false, c23 = false;
  std::string clash, file, path;
};

class FindLiterals : public clang::ASTConsumer {
public:
  FindLiterals(clang::CompilerInstance &ci, Literals &out, unsigned offset, std::string name)
      : pp_(ci.getPreprocessor()), out_(out), offset_(offset), name_(std::move(name)) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    const clang::LangOptions &lo = ctx.getLangOpts();
    out_.cxx = lo.CPlusPlus;
    out_.cxx11 = lo.CPlusPlus11;
    out_.c23 = lo.C23;
    clang::FileID main = sm.getMainFileID();
    std::string text = sm.getBufferData(main).str();
    if (auto e = sm.getFileEntryRefForID(main)) {
      llvm::SmallString<256> path(e->getName());
      sm.getFileManager().makeAbsolutePath(path);
      out_.path = path.str().str();
      out_.file = fileKey(out_.path);
    }
    if (!name_.empty()) {
      if (pp_.getIdentifierInfo(name_)->isKeyword(lo))
        out_.clash = "'" + name_ + "' is a keyword";
      else if (pp_.isMacroDefined(name_))
        out_.clash = "a macro named '" + name_ + "' is defined";
    }
    clang::PrintingPolicy policy(lo);
    struct V : clang::RecursiveASTVisitor<V> {
      FindLiterals &self;
      clang::ASTContext &ctx;
      const std::string &text;
      clang::PrintingPolicy &policy;
      const clang::Decl *top = nullptr, *outer = nullptr;
      const clang::FunctionDecl *fn = nullptr;
      unsigned topAt = 0, outerAt = 0;
      std::string topIndent;
      bool shouldVisitTemplateInstantiations() const { return false; }
      static bool topContext(const clang::DeclContext *dc) {
        return dc->isTranslationUnit() || dc->isNamespace() || dc->isExternCContext() ||
               llvm::isa<clang::LinkageSpecDecl>(dc);
      }
      /// Where a declaration before `d` goes: the start of its line (or `d`
      /// when code precedes it on the line), before its comment.
      unsigned before(const clang::Decl *d) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        clang::SourceLocation b = sm.getFileLoc(d->getBeginLoc());
        if (const clang::RawComment *c = ctx.getRawCommentForDeclNoCache(d))
          if (sm.isBeforeInTranslationUnit(c->getBeginLoc(), b) && sm.getFileID(c->getBeginLoc()) == sm.getMainFileID())
            b = c->getBeginLoc();
        unsigned o = sm.getFileOffset(b);
        unsigned at = lineStartOf(text, o);
        return llvm::StringRef(text).slice(at, o).trim().empty() ? at : o;
      }
      bool TraverseDecl(clang::Decl *d) {
        if (!d)
          return true;
        const clang::SourceManager &sm0 = ctx.getSourceManager();
        bool setsOuter = !outer && !llvm::isa<clang::TranslationUnitDecl>(d) && d->getLexicalDeclContext() &&
                         d->getLexicalDeclContext()->isTranslationUnit() &&
                         sm0.getFileID(sm0.getFileLoc(d->getBeginLoc())) == sm0.getMainFileID();
        if (setsOuter) {
          outer = d;
          outerAt = before(d);
        }
        struct Reset {
          const clang::Decl *&o;
          bool on;
          ~Reset() {
            if (on)
              o = nullptr;
          }
        } reset{outer, setsOuter};
        bool sets = !top && !llvm::isa<clang::NamespaceDecl, clang::LinkageSpecDecl, clang::TranslationUnitDecl>(d) &&
                    d->getLexicalDeclContext() && topContext(d->getLexicalDeclContext());
        if (sets) {
          const clang::SourceManager &sm = ctx.getSourceManager();
          clang::SourceLocation b = sm.getFileLoc(d->getBeginLoc());
          // Only the main file's declarations hold literals we change; the
          // others are still looked at for names (clash).
          if (sm.getFileID(b) != sm.getMainFileID())
            return clang::RecursiveASTVisitor<V>::TraverseDecl(d);
          top = d;
          topAt = before(d);
          topIndent = indentOf(text, sm.getFileOffset(b));
        }
        const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d);
        bool setsFn = f && !fn;
        if (setsFn)
          fn = f;
        bool r = clang::RecursiveASTVisitor<V>::TraverseDecl(d);
        if (setsFn)
          fn = nullptr;
        if (sets)
          top = nullptr;
        return r;
      }
      bool VisitNamedDecl(clang::NamedDecl *d) {
        if (self.out_.clash.empty() && !self.name_.empty() && d->getIdentifier() && d->getName() == self.name_)
          self.out_.clash = "'" + self.name_ + "' is declared at " + where(ctx.getSourceManager(), d->getLocation());
        return true;
      }
      void site(const clang::Expr *e, clang::SourceLocation b, clang::SourceLocation last, std::string key,
                std::string type, bool isString, bool isInteger) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        if (!top || b.isMacroID() || last.isMacroID() || sm.getFileID(b) != sm.getMainFileID())
          return;
        // Only literals as written (not implicit ones), not in asm or __func__.
        clang::Token tok;
        if (clang::Lexer::getRawToken(b, tok, sm, ctx.getLangOpts(), true) ||
            !(tok.is(clang::tok::numeric_constant) || clang::tok::isStringLiteral(tok.getKind()) ||
              tok.isOneOf(clang::tok::char_constant, clang::tok::wide_char_constant, clang::tok::utf8_char_constant,
                          clang::tok::utf16_char_constant, clang::tok::utf32_char_constant)))
          return;
        for (const auto &p : ctx.getParents(*e))
          if (p.get<clang::AsmStmt>() || p.get<clang::PredefinedExpr>())
            return;
        Site s;
        // A case label, an enumerator, a bit-field width, an array size,
        // _Static_assert: C needs an integer constant expression there.
        clang::DynTypedNodeList up = ctx.getParents(*e);
        for (int guard = 0; guard < 64 && !up.empty(); ++guard) {
          const clang::DynTypedNode &n = up[0];
          if (n.get<clang::ConstantExpr>() || n.get<clang::CaseStmt>() || n.get<clang::EnumConstantDecl>() ||
              n.get<clang::StaticAssertDecl>() || n.get<clang::TypeLoc>() || n.get<clang::FieldDecl>()) {
            s.needsConstant = true;
            break;
          }
          if (n.get<clang::Decl>())
            break;
          up = ctx.getParents(n);
        }
        s.key = std::move(key);
        s.begin = sm.getFileOffset(b);
        s.end = sm.getFileOffset(last) + clang::Lexer::MeasureTokenLength(last, sm, ctx.getLangOpts());
        s.top = topAt;
        s.indent = topIndent;
        s.scope = top->getLexicalDeclContext();
        s.outer = outer ? outerAt : topAt;
        s.fn = fn ? static_cast<int>(sm.getFileOffset(sm.getFileLoc(fn->getBeginLoc()))) : -1;
        if (self.offset_ >= s.begin && self.offset_ <= s.end && self.out_.at < 0) {
          self.out_.at = static_cast<int>(self.out_.sites.size());
          self.out_.type = std::move(type);
          self.out_.text = text.substr(s.begin, s.end - s.begin);
          self.out_.isString = isString;
          self.out_.isInteger = isInteger;
        }
        self.out_.sites.push_back(std::move(s));
      }
      std::string typeOf(const clang::Expr *e) { return e->getType().getUnqualifiedType().getAsString(policy); }
      /// Only the main file's literals, outside any macro, are looked at.
      bool mine(clang::SourceLocation l) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        return top && l.isValid() && !l.isMacroID() && sm.getFileID(l) == sm.getMainFileID();
      }
      bool VisitIntegerLiteral(clang::IntegerLiteral *l) {
        if (!mine(l->getLocation()))
          return true;
        bool u = l->getType()->isUnsignedIntegerType();
        site(l, l->getLocation(), l->getLocation(), "i|" + typeOf(l) + "|" + llvm::toString(l->getValue(), 10, !u),
             typeOf(l), false, true);
        return true;
      }
      bool VisitFloatingLiteral(clang::FloatingLiteral *l) {
        if (!mine(l->getLocation()))
          return true;
        site(l, l->getLocation(), l->getLocation(),
             "f|" + typeOf(l) + "|" + llvm::toString(l->getValue().bitcastToAPInt(), 16, false), typeOf(l), false,
             false);
        return true;
      }
      bool VisitCharacterLiteral(clang::CharacterLiteral *l) {
        if (!mine(l->getLocation()))
          return true;
        site(l, l->getLocation(), l->getLocation(),
             "c|" + typeOf(l) + "|" + std::to_string(static_cast<int>(l->getKind())) + "|" +
                 std::to_string(l->getValue()),
             typeOf(l), false, l->getType()->isIntegerType());
        return true;
      }
      bool VisitStringLiteral(clang::StringLiteral *l) {
        // Unevaluated strings (static_assert messages, asm, attributes) have
        // no type.
        if (!mine(l->getBeginLoc()) || l->isUnevaluated() || l->getType().isNull())
          return true;
        const auto *at = ctx.getAsArrayType(l->getType());
        if (!at)
          return true;
        std::string elem = at->getElementType().getUnqualifiedType().getAsString(policy);
        site(l, l->getBeginLoc(), l->getStrTokenLoc(l->getNumConcatenated() - 1),
             "s|" + std::to_string(static_cast<int>(l->getKind())) + "|" + l->getBytes().str(), elem, true, false);
        return true;
      }
    } v{{}, *this, ctx, text, policy};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
  }

private:
  clang::Preprocessor &pp_;
  Literals &out_;
  unsigned offset_;
  std::string name_;
};

} // namespace

llvm::Expected<json::Value> introduceConstant(Engine &engine, const json::Object &params,
                                              const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  std::string name = llvm::StringRef(params.getString("name").value_or("")).trim().str();
  std::string form = params.getString("form").value_or("").str();
  std::string scope = params.getString("scope").value_or("this").str();
  if (file.empty() || !offset)
    return fail("constant/introduce needs file and offset");
  if (!isIdent(name))
    return fail("'" + name + "' is not a name for a constant.");
  if (scope != "this" && scope != "function" && scope != "file")
    return fail("Unknown scope '" + scope + "'.");
  std::vector<Overlay> overlays = parseOverlays(params);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  auto tasks = tasksFor(engine, params, fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return fail("no configuration to parse in");
  Literals lits;
  std::vector<Error> firstErrors = run(tasks->front(), file, overlays, [&](clang::CompilerInstance &ci) {
    return std::make_unique<FindLiterals>(ci, lits, static_cast<unsigned>(*offset), name);
  });
  if (cancelled)
    return fail("cancelled");
  if (lits.at < 0)
    return fail("Place the cursor on a number, a character or a string (not in a macro).");
  const Site &here = lits.sites[static_cast<size_t>(lits.at)];

  // The form, by language.
  if (form.empty())
    form = lits.cxx ? (lits.cxx11 ? "constexpr" : "static const") : "static const";
  bool allowed = form == "static const" || form == "define" ||
                 (form == "constexpr" && (lits.cxx11 || lits.c23)) || (form == "enum" && !lits.cxx);
  if (!allowed)
    return fail("'" + form + "' is not a form of constant for this file (" +
                (lits.cxx ? std::string("C++") : std::string(lits.c23 ? "C23" : "C")) + ").");
  if (form == "enum" && !lits.isInteger)
    return fail("An enum constant holds an integer; '" + lits.text + "' is not one.");
  if (scope == "function" && here.fn < 0)
    return fail("The literal is not in a function.");

  // The literals replaced.
  std::vector<const Site *> chosen;
  for (const Site &s : lits.sites)
    if (&s == &here || (scope != "this" && s.key == here.key && (scope == "file" || s.fn == here.fn)))
      chosen.push_back(&s);
  std::sort(chosen.begin(), chosen.end(), [](const Site *a, const Site *b) { return a->begin < b->begin; });
  chosen.erase(std::unique(chosen.begin(), chosen.end(),
                           [](const Site *a, const Site *b) { return a->begin == b->begin; }),
               chosen.end());

  json::Array notes;
  if (!lits.clash.empty())
    notes.push_back(note("clash", "blocker",
                         "The constant cannot be named '" + name + "': " + lits.clash +
                             ", and a use could refer to it. Choose another name.",
                         lits.path));
  if (!lits.cxx && form == "static const")
    for (const Site *s : chosen)
      if (s->needsConstant) {
        notes.push_back(note("notConstant", "warning",
                             "A use is where C needs a constant expression (a case label, an array size, an "
                             "enumerator): a static const is accepted there only as a compiler extension. Use "
                             "enum or define.",
                             lits.path));
        break;
      }
  std::string decl;
  // Before the first use's top-level declaration when every use is in its
  // namespace, else at file level.
  Site first = *chosen.front();
  if (std::any_of(chosen.begin(), chosen.end(), [&](const Site *s) { return s->scope != first.scope; })) {
    first.top = first.outer;
    first.indent.clear();
  }
  if (form == "define")
    decl = "#define " + name + " " + lits.text + "\n\n";
  else if (form == "enum")
    decl = first.indent + "enum { " + name + " = " + lits.text + " };\n\n";
  else {
    std::string head = form == "constexpr" ? "constexpr " : "static const ";
    decl = first.indent + head + lits.type + " " + name + (lits.isString ? "[]" : "") + " = " + lits.text + ";\n\n";
  }
  mv::Plan p;
  std::string text = fileText(overlays, lits.path);
  p.file(lits.path, text);
  p.add(lits.path, {first.top, 0, decl});
  for (const Site *s : chosen)
    p.add(lits.path, {s->begin, s->end - s->begin, name});

  std::vector<std::string> files{file};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto s = v.getAsString())
        if (std::none_of(files.begin(), files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*s); }))
          files.push_back(s->str());
  const size_t nf = files.size();
  std::vector<std::vector<Error>> before(tasks->size() * nf);
  parallel(
      before.size(),
      [&](size_t i) {
        if (i == 0)
          before[i] = firstErrors;
        else
          before[i] = run((*tasks)[i / nf], files[i % nf], overlays, [] { return std::make_unique<mv::Parse>(); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  std::string count = chosen.size() == 1 ? "" : " (" + std::to_string(chosen.size()) + " uses)";
  return finishPlan(p, *tasks, files, overlays, before, std::move(notes),
                    json::Object{{"name", lits.text},
                                 {"newName", name},
                                 {"kind", "constant"},
                                 {"title", "Introduce constant '" + name + "'" + count}},
                    lits.path, cancelled);
}

// ---------------------------------------------------------------------------
// Macros (ADR-025 items 2 and 3)

namespace {

/// The macro's #define.
struct MacroDef {
  std::string file, path, body;
  unsigned begin = 0, end = 0, line = 0; // the directive's whole lines
  unsigned bodyEnd = 0;                  // where the body ends (a comment may follow)
  bool functionLike = false, variadic = false, pastes = false, system = false;
  std::vector<std::string> params;
};

/// One expansion of the macro.
struct Expansion {
  std::string path, problem, code; // code: preprocessor, notExpression, lvalue, name
  unsigned line = 0;
  std::string type;                // the expansion's type
  std::vector<std::string> args;   // each argument's type ("" when unused)
  bool sideEffects = false;        // an argument used twice has side effects
  bool resultWritten = false;      // the expansion is assigned to or its address taken
};

struct MacroRecord {
  std::string name;
  std::vector<MacroDef> defs;
  std::map<std::pair<std::string, unsigned>, Expansion> expansions; // by place
  bool cxx = false, cxx11 = false, c23 = false;
};

/// Per unit: the macro's definitions and expansions, as the preprocessor
/// sees them, then the expressions they become.
class MacroUses : public clang::ASTConsumer {
public:
  MacroUses(clang::CompilerInstance &ci, MacroRecord &r) : sm_(ci.getSourceManager()), r_(r) {
    struct Callbacks : clang::PPCallbacks {
      MacroUses &self;
      clang::Preprocessor &pp;
      Callbacks(MacroUses &s, clang::Preprocessor &p) : self(s), pp(p) {}
      bool ours(const clang::Token &t) {
        return t.getIdentifierInfo() && t.getIdentifierInfo()->getName() == self.r_.name;
      }
      void MacroDefined(const clang::Token &t, const clang::MacroDirective *md) override {
        if (ours(t))
          self.define(t, md->getMacroInfo());
      }
      void MacroExpands(const clang::Token &t, const clang::MacroDefinition &, clang::SourceRange range,
                        const clang::MacroArgs *args) override {
        if (!ours(t))
          return;
        if (pp.isParsingIfOrElifDirective())
          self.preprocessor(t.getLocation(), "is used in #if");
        else
          self.expanded(t.getLocation(), range, args);
      }
      void Defined(const clang::Token &t, const clang::MacroDefinition &, clang::SourceRange) override {
        if (ours(t))
          self.preprocessor(t.getLocation(), "is tested with defined()");
      }
      void Ifdef(clang::SourceLocation, const clang::Token &t, const clang::MacroDefinition &) override {
        if (ours(t))
          self.preprocessor(t.getLocation(), "is tested with #ifdef");
      }
      void Ifndef(clang::SourceLocation, const clang::Token &t, const clang::MacroDefinition &) override {
        if (ours(t))
          self.preprocessor(t.getLocation(), "is tested with #ifndef");
      }
      void MacroUndefined(const clang::Token &t, const clang::MacroDefinition &, const clang::MacroDirective *) override {
        if (ours(t))
          self.preprocessor(t.getLocation(), "is undefined with #undef");
      }
    };
    ci.getPreprocessor().addPPCallbacks(std::make_unique<Callbacks>(*this, ci.getPreprocessor()));
    lo_ = &ci.getLangOpts();
  }

  void HandleTranslationUnit(clang::ASTContext &ctx) override;

private:
  struct Pending {
    clang::SourceLocation name; // the expansion's name token
    std::vector<std::pair<clang::SourceLocation, clang::SourceLocation>> args; // spelling of each argument
  };

  std::pair<std::string, unsigned> placeKey(clang::SourceLocation loc) {
    clang::SourceLocation f = sm_.getFileLoc(loc);
    clang::SourceLocation sp = sm_.getSpellingLoc(loc);
    auto e = sm_.getFileEntryRefForID(sm_.getFileID(f));
    std::string k = e ? fileKey(e->getName().str()) : "?";
    return {k + "@" + std::to_string(sm_.getFileOffset(sp)), sm_.getFileOffset(f)};
  }
  Expansion &at(clang::SourceLocation loc) {
    Expansion &x = r_.expansions[placeKey(loc)];
    if (x.path.empty()) {
      clang::SourceLocation f = sm_.getFileLoc(loc);
      if (auto e = sm_.getFileEntryRefForID(sm_.getFileID(f))) {
        llvm::SmallString<256> path(e->getName());
        sm_.getFileManager().makeAbsolutePath(path);
        x.path = path.str().str();
      }
      x.line = sm_.getPresumedLineNumber(f);
    }
    return x;
  }
  void preprocessor(clang::SourceLocation loc, const std::string &what) {
    Expansion &x = at(loc);
    x.code = "preprocessor";
    x.problem = what;
  }
  void expanded(clang::SourceLocation name, clang::SourceRange, const clang::MacroArgs *args) {
    Expansion &x = at(name);
    if (x.code.empty()) {
      x.code = "notExpression";
      x.problem = "is not used as a whole expression";
    }
    Pending p{name, {}};
    if (args)
      for (unsigned i = 0; i < args->getNumMacroArguments(); ++i) {
        const clang::Token *t = args->getUnexpArgument(i);
        clang::SourceLocation b, e;
        for (; t && t->isNot(clang::tok::eof); ++t) {
          if (b.isInvalid())
            b = sm_.getSpellingLoc(t->getLocation());
          e = sm_.getSpellingLoc(t->getLocation());
        }
        p.args.push_back({b, e});
      }
    pending_.push_back(std::move(p));
  }
  void define(const clang::Token &t, const clang::MacroInfo *mi) {
    clang::SourceLocation loc = t.getLocation();
    if (loc.isMacroID() || !mi)
      return;
    auto e = sm_.getFileEntryRefForID(sm_.getFileID(loc));
    if (!e)
      return;
    MacroDef d;
    llvm::SmallString<256> path(e->getName());
    sm_.getFileManager().makeAbsolutePath(path);
    d.path = path.str().str();
    d.file = fileKey(d.path);
    d.system = sm_.isInSystemHeader(loc);
    d.line = sm_.getPresumedLineNumber(loc);
    d.functionLike = mi->isFunctionLike();
    d.variadic = mi->isVariadic();
    for (const clang::IdentifierInfo *p : mi->params())
      d.params.push_back(p->getName().str());
    for (const clang::Token &b : mi->tokens())
      if (b.isOneOf(clang::tok::hash, clang::tok::hashhash, clang::tok::hashat))
        d.pastes = true;
    llvm::StringRef text = sm_.getBufferData(sm_.getFileID(loc));
    unsigned nameAt = sm_.getFileOffset(loc);
    d.begin = lineStartOf(text.str(), nameAt);
    unsigned defEnd = sm_.getFileOffset(mi->getDefinitionEndLoc()) +
                      clang::Lexer::MeasureTokenLength(mi->getDefinitionEndLoc(), sm_, *lo_);
    if (mi->tokens_empty())
      defEnd = nameAt + t.getLength();
    if (!mi->tokens_empty()) {
      unsigned bb = sm_.getFileOffset(mi->tokens().front().getLocation());
      d.body = text.slice(bb, defEnd).str();
      // Continuation lines become one line.
      std::string flat;
      for (size_t i = 0; i < d.body.size(); ++i) {
        if (d.body[i] == '\\' && i + 1 < d.body.size() && (d.body[i + 1] == '\n' || d.body[i + 1] == '\r')) {
          while (i + 1 < d.body.size() && (d.body[i + 1] == '\n' || d.body[i + 1] == '\r'))
            ++i;
          flat += ' ';
          continue;
        }
        flat += d.body[i];
      }
      d.body = flat;
    }
    d.bodyEnd = defEnd;
    unsigned end = defEnd;
    while (end < text.size() && text[end] != '\n')
      ++end;
    d.end = end < text.size() ? end + 1 : end;
    r_.defs.push_back(std::move(d));
  }

  const clang::SourceManager &sm_;
  const clang::LangOptions *lo_ = nullptr;
  MacroRecord &r_;
  std::vector<Pending> pending_;
};

void MacroUses::HandleTranslationUnit(clang::ASTContext &ctx) {
  r_.cxx = ctx.getLangOpts().CPlusPlus;
  r_.cxx11 = ctx.getLangOpts().CPlusPlus11;
  r_.c23 = ctx.getLangOpts().C23;
  if (pending_.empty())
    return;
  // The outermost expression that each expansion makes, whole.
  std::map<unsigned, const clang::Expr *> whole; // name token (raw) → expression
  struct V : clang::RecursiveASTVisitor<V> {
    clang::ASTContext &ctx;
    std::map<unsigned, const clang::Expr *> &whole;
    std::set<unsigned> wanted;
    std::set<unsigned> edges(clang::SourceLocation l, bool start) {
      const clang::SourceManager &sm = ctx.getSourceManager();
      std::set<unsigned> out;
      for (int guard = 0; guard < 64 && l.isMacroID(); ++guard) {
        if (!sm.isMacroArgExpansion(l)) {
          // An edge of the expansion `l` is in: named by where it starts.
          clang::SourceLocation m;
          bool at = start ? clang::Lexer::isAtStartOfMacroExpansion(l, sm, ctx.getLangOpts(), &m)
                          : clang::Lexer::isAtEndOfMacroExpansion(l, sm, ctx.getLangOpts(), &m);
          if (at)
            out.insert(sm.getImmediateExpansionRange(l).getBegin().getRawEncoding());
        }
        l = sm.isMacroArgExpansion(l) ? sm.getImmediateSpellingLoc(l)
                                      : (start ? sm.getImmediateExpansionRange(l).getBegin()
                                               : sm.getImmediateExpansionRange(l).getEnd());
      }
      return out;
    }
    bool VisitExpr(clang::Expr *e) {
      clang::SourceLocation b = e->getBeginLoc(), en = e->getEndLoc();
      if (!b.isMacroID() || !en.isMacroID())
        return true;
      // The expansions (where their names were written) the expression
      // starts and ends, at any level: an expansion inside another macro's
      // argument reaches the AST through that argument.
      std::set<unsigned> starts = edges(b, true), ends = edges(en, false);
      for (unsigned raw : starts)
        if (ends.count(raw) && wanted.count(raw) && !whole.count(raw))
          whole[raw] = e;
      return true;
    }
  } v{{}, ctx, whole, {}};
  for (const Pending &p : pending_)
    v.wanted.insert(p.name.getRawEncoding());
  v.TraverseDecl(ctx.getTranslationUnitDecl());
  clang::PrintingPolicy policy(ctx.getLangOpts());
  auto typeOf = [&](const clang::Expr *e) {
    clang::QualType t = e->getType();
    if (t->isArrayType() || t->isFunctionType())
      t = ctx.getDecayedType(t);
    return t.getUnqualifiedType().getAsString(policy);
  };
  for (const Pending &p : pending_) {
    Expansion &x = at(p.name);
    if (x.code == "preprocessor")
      continue;
    auto it = whole.find(p.name.getRawEncoding());
    if (it == whole.end())
      continue; // not a whole expression
    const clang::Expr *e = it->second;
    x.code.clear();
    x.problem.clear();
    // String literals keep their array type (a constant of it keeps sizeof).
    const clang::Expr *bare = e->IgnoreParenImpCasts();
    x.type = llvm::isa<clang::StringLiteral>(bare) ? bare->getType().getUnqualifiedType().getAsString(policy)
                                                   : typeOf(e);
    // A function's result cannot be assigned to (sizeof and the like count
    // as unknown uses: only a constant can take them).
    if (e->isGLValue() && mayWrite(ctx, e))
      x.resultWritten = true;
    // The arguments as they appear in the expansion; the names the body uses.
    std::vector<std::vector<const clang::Expr *>> found(p.args.size());
    struct A : clang::RecursiveASTVisitor<A> {
      const clang::SourceManager &sm;
      const Pending &p;
      std::vector<std::vector<const clang::Expr *>> &found;
      std::vector<const clang::DeclRefExpr *> bodyNames;
      const clang::Expr *skip = nullptr;
      bool TraverseStmt(clang::Stmt *s) {
        if (!s)
          return true;
        if (const auto *e = llvm::dyn_cast<clang::Expr>(s); e && e->getBeginLoc().isMacroID() &&
                                                            sm.isMacroArgExpansion(e->getBeginLoc())) {
          clang::SourceLocation b = sm.getSpellingLoc(e->getBeginLoc()), en = sm.getSpellingLoc(e->getEndLoc());
          for (size_t i = 0; i < p.args.size(); ++i)
            if (b == p.args[i].first && en == p.args[i].second) {
              found[i].push_back(e);
              return true; // the argument, whole: not the body's
            }
        }
        return clang::RecursiveASTVisitor<A>::TraverseStmt(s);
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        if (r->getLocation().isMacroID() && !sm.isMacroArgExpansion(r->getLocation()))
          bodyNames.push_back(r);
        return true;
      }
    } a{{}, sm_, p, found, {}};
    a.TraverseStmt(const_cast<clang::Expr *>(e));
    for (size_t i = 0; i < found.size(); ++i) {
      if (found[i].empty()) {
        x.args.push_back("");
        continue;
      }
      x.args.push_back(typeOf(found[i].front()));
      for (const clang::Expr *ae : found[i])
        if (mayWrite(ctx, ae)) {
          x.code = "lvalue";
          x.problem = "changes its argument " + std::to_string(i + 1);
        }
      if (found[i].size() > 1 && found[i].front()->HasSideEffects(ctx))
        x.sideEffects = true;
    }
    for (const clang::DeclRefExpr *r : a.bodyNames) {
      const clang::ValueDecl *d = r->getDecl();
      bool local = d->getDeclContext()->isFunctionOrMethod();
      if (local && !llvm::isa<clang::EnumConstantDecl>(d)) {
        x.code = "name";
        x.problem = "names '" + d->getNameAsString() + "', local to where it is used";
      }
    }
  }
}

struct MacroContext {
  std::vector<Overlay> overlays;
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  std::vector<Task> tasks;
  std::vector<std::string> files;
  std::vector<MacroRecord> seen;
  std::vector<std::vector<Error>> before;
  MacroRecord all;
  MacroDef def;
};

/// The identifier around `offset` in `text`.
std::string identAt(const std::string &text, unsigned offset) {
  auto word = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
  unsigned b = std::min<unsigned>(offset, static_cast<unsigned>(text.size())), e = b;
  while (b > 0 && word(text[b - 1]))
    --b;
  while (e < text.size() && word(text[e]))
    ++e;
  return text.substr(b, e - b);
}

llvm::Expected<std::unique_ptr<MacroContext>> loadMacro(Engine &engine, const json::Object &params,
                                                        const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto c = std::make_unique<MacroContext>();
  std::string file = params.getString("file").value_or("").str();
  auto offset = params.getInteger("offset");
  if (file.empty() || !offset)
    return fail("macro/* needs file and offset");
  c->overlays = parseOverlays(params);
  std::string name = identAt(fileText(c->overlays, file), static_cast<unsigned>(*offset));
  if (!isIdent(name))
    return fail("Place the cursor on the name of a macro.");
  auto tasks = tasksFor(engine, params, c->fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return fail("no configuration to parse in");
  c->tasks = std::move(*tasks);
  c->files.push_back(file);
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto s = v.getAsString())
        if (std::none_of(c->files.begin(), c->files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*s); }))
          c->files.push_back(s->str());
  const size_t nf = c->files.size();
  c->seen.resize(c->tasks.size() * nf);
  c->before.resize(c->seen.size());
  for (MacroRecord &r : c->seen)
    r.name = name;
  parallel(
      c->seen.size(),
      [&](size_t i) {
        c->before[i] = run(c->tasks[i / nf], c->files[i % nf], c->overlays,
                           [&](clang::CompilerInstance &ci) { return std::make_unique<MacroUses>(ci, c->seen[i]); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  c->all.name = name;
  std::set<std::pair<std::string, unsigned>> defs;
  for (const MacroRecord &r : c->seen) {
    c->all.cxx |= r.cxx;
    c->all.cxx11 |= r.cxx11;
    c->all.c23 |= r.c23;
    for (const MacroDef &d : r.defs)
      if (defs.insert({d.file, d.begin}).second)
        c->all.defs.push_back(d);
    for (const auto &[k, x] : r.expansions) {
      auto [it, fresh] = c->all.expansions.emplace(k, x);
      if (!fresh && it->second.code.empty() && !x.code.empty())
        it->second = x; // a problem in any configuration counts
    }
  }
  if (c->all.defs.empty())
    return fail("'" + name + "' is not a macro defined in the project.");
  if (c->all.defs.size() > 1)
    return fail("'" + name + "' is defined more than once (" +
                llvm::sys::path::filename(c->all.defs[0].path).str() + ":" + std::to_string(c->all.defs[0].line) +
                ", " + llvm::sys::path::filename(c->all.defs[1].path).str() + ":" +
                std::to_string(c->all.defs[1].line) + "); it cannot become one declaration.");
  c->def = c->all.defs.front();
  if (c->def.system)
    return fail("'" + name + "' is defined in a system header.");
  if (std::none_of(c->files.begin(), c->files.end(), [&](const std::string &x) { return fileKey(x) == c->def.file; }))
    c->files.push_back(c->def.path);
  return c;
}

/// Blockers for every expansion that cannot follow; the types seen.
void expansionNotes(const MacroContext &c, json::Array &notes, std::set<std::string> &types) {
  std::set<std::string> said;
  for (const auto &[k, x] : c.all.expansions) {
    if (!x.code.empty()) {
      std::string msg = "'" + c.all.name + "' " + x.problem + " at " + llvm::sys::path::filename(x.path).str() + ":" +
                        std::to_string(x.line) + ".";
      if (said.insert(msg).second)
        notes.push_back(note(x.code, "blocker", msg, x.path));
      continue;
    }
    types.insert(x.type);
  }
}

} // namespace

llvm::Expected<json::Value> macroToConstant(Engine &engine, const json::Object &params,
                                            const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto loaded = loadMacro(engine, params, cancelled);
  if (!loaded)
    return loaded.takeError();
  MacroContext &c = **loaded;
  const MacroDef &d = c.def;
  const std::string &name = c.all.name;
  if (d.functionLike)
    return fail("'" + name + "' takes arguments: convert it to a function instead.");
  if (d.body.empty())
    return fail("'" + name + "' has no value.");
  std::string form = params.getString("form").value_or("").str();
  if (form.empty())
    form = c.all.cxx11 ? "constexpr" : "static const";
  bool allowed = form == "static const" || (form == "constexpr" && (c.all.cxx11 || c.all.c23)) ||
                 (form == "enum" && !c.all.cxx);
  if (!allowed)
    return fail("'" + form + "' is not a form of constant for this file.");
  json::Array notes;
  std::set<std::string> types;
  expansionNotes(c, notes, types);
  if (types.size() > 1)
    notes.push_back(note("types", "blocker",
                         "'" + name + "' is used as " + *types.begin() + " and as " + *std::next(types.begin()) +
                             ": one constant has one type.",
                         d.path));
  if (types.empty() && notes.empty())
    return fail("'" + name + "' is not used in the files searched: its type is unknown.");
  std::string type = types.empty() ? "int" : *types.begin();
  bool isArray = type.find('[') != std::string::npos;
  if (form == "enum" && (isArray || type.find("int") == std::string::npos))
    return fail("An enum constant holds an integer; '" + name + "' is " + type + ".");
  std::string decl;
  std::string body = llvm::StringRef(d.body).trim().str();
  if (form == "enum")
    decl = "enum { " + name + " = " + body + " };";
  else {
    std::string elem = isArray ? type.substr(0, type.find('[')) : type;
    while (!elem.empty() && elem.back() == ' ')
      elem.pop_back();
    if (llvm::StringRef(elem).starts_with("const "))
      elem = elem.substr(6);
    decl = (form == "constexpr" ? "constexpr " : "static const ") + elem + " " + name + (isArray ? "[]" : "") +
           " = " + body + ";";
  }
  mv::Plan p;
  std::string text = fileText(c.overlays, d.path);
  p.file(d.path, text);
  // The rest of the directive's line (a comment) stays after it.
  std::string rest = text.substr(d.bodyEnd, d.end - d.bodyEnd);
  p.add(d.path, {d.begin, d.end - d.begin, decl + rest});
  return finishPlan(p, c.tasks, c.files, c.overlays, c.before, std::move(notes),
                    json::Object{{"name", name},
                                 {"newName", name},
                                 {"kind", "macro"},
                                 {"title", "Convert macro '" + name + "' to a constant"}},
                    d.path, cancelled);
}

llvm::Expected<json::Value> macroToFunction(Engine &engine, const json::Object &params,
                                            const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto loaded = loadMacro(engine, params, cancelled);
  if (!loaded)
    return loaded.takeError();
  MacroContext &c = **loaded;
  const MacroDef &d = c.def;
  const std::string &name = c.all.name;
  if (!d.functionLike)
    return fail("'" + name + "' takes no arguments: convert it to a constant instead.");
  if (d.variadic)
    return fail("'" + name + "' takes a variable number of arguments.");
  if (d.pastes)
    return fail("'" + name + "' uses # or ##: a function cannot make strings or names of its arguments.");
  if (d.params.empty())
    return fail("'" + name + "' has no parameters.");
  json::Array notes;
  std::set<std::string> types;
  expansionNotes(c, notes, types);
  if (types.size() > 1)
    notes.push_back(note("types", "blocker",
                         "'" + name + "' gives " + *types.begin() + " and " + *std::next(types.begin()) +
                             ": a function has one return type.",
                         d.path));
  std::vector<std::set<std::string>> argTypes(d.params.size());
  bool sideEffects = false, any = false;
  for (const auto &[k, x] : c.all.expansions) {
    if (!x.code.empty())
      continue;
    if (x.resultWritten)
      notes.push_back(note("lvalue", "blocker",
                           "The result of '" + name + "' is assigned to, has its address taken or its size asked at " +
                               llvm::sys::path::filename(x.path).str() + ":" + std::to_string(x.line) +
                               ": a function returns a value.",
                           x.path));
    any = true;
    sideEffects |= x.sideEffects;
    for (size_t i = 0; i < x.args.size() && i < argTypes.size(); ++i)
      if (!x.args[i].empty())
        argTypes[i].insert(x.args[i]);
  }
  if (!any && notes.empty())
    return fail("'" + name + "' is not used in the files searched: the types of its parameters are unknown.");
  std::string sig;
  for (size_t i = 0; i < d.params.size(); ++i) {
    if (argTypes[i].empty()) {
      if (any)
        return fail("Parameter '" + d.params[i] + "' of '" + name + "' is not used: its type is unknown.");
      continue;
    }
    if (argTypes[i].size() > 1)
      notes.push_back(note("types", "blocker",
                           "Parameter '" + d.params[i] + "' of '" + name + "' gets " + *argTypes[i].begin() +
                               " and " + *std::next(argTypes[i].begin()) + ": a function parameter has one type.",
                           d.path));
    std::string t = *argTypes[i].begin();
    if (t.find('(') != std::string::npos)
      return fail("Parameter '" + d.params[i] + "' of '" + name + "' is a function pointer (" + t +
                  "): name its type with a typedef first.");
    sig += (sig.empty() ? "" : ", ") + t + (t.back() == '*' ? "" : " ") + d.params[i];
  }
  if (sideEffects)
    notes.push_back(note("sideEffects", "warning",
                         "A call of '" + name +
                             "' passes an argument with side effects to a parameter the macro uses more than "
                             "once: the function evaluates it once, which changes what the program does.",
                         d.path));
  std::string ret = types.empty() ? "void" : *types.begin();
  std::string body = llvm::StringRef(d.body).trim().str();
  std::string head = (c.all.cxx ? "inline " : "static inline ") + ret + (ret.back() == '*' ? "" : " ") + name +
                     "(" + sig + ")";
  std::string fn = head + (ret == "void" ? " { " + body + "; }" : " { return " + body + "; }");
  mv::Plan p;
  std::string text = fileText(c.overlays, d.path);
  p.file(d.path, text);
  std::string rest = text.substr(d.bodyEnd, d.end - d.bodyEnd);
  p.add(d.path, {d.begin, d.end - d.begin, fn + rest});
  return finishPlan(p, c.tasks, c.files, c.overlays, c.before, std::move(notes),
                    json::Object{{"name", name},
                                 {"newName", name},
                                 {"kind", "macro"},
                                 {"title", "Convert macro '" + name + "' to a function"}},
                    d.path, cancelled);
}

} // namespace opcode
