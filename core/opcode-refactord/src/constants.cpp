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
#include <clang/Lex/Preprocessor.h>
#include <llvm/Support/Path.h>

#include <algorithm>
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
      bool VisitIntegerLiteral(clang::IntegerLiteral *l) {
        bool u = l->getType()->isUnsignedIntegerType();
        site(l, l->getLocation(), l->getLocation(), "i|" + typeOf(l) + "|" + llvm::toString(l->getValue(), 10, !u),
             typeOf(l), false, true);
        return true;
      }
      bool VisitFloatingLiteral(clang::FloatingLiteral *l) {
        site(l, l->getLocation(), l->getLocation(),
             "f|" + typeOf(l) + "|" + llvm::toString(l->getValue().bitcastToAPInt(), 16, false), typeOf(l), false,
             false);
        return true;
      }
      bool VisitCharacterLiteral(clang::CharacterLiteral *l) {
        site(l, l->getLocation(), l->getLocation(),
             "c|" + typeOf(l) + "|" + std::to_string(static_cast<int>(l->getKind())) + "|" +
                 std::to_string(l->getValue()),
             typeOf(l), false, l->getType()->isIntegerType());
        return true;
      }
      bool VisitStringLiteral(clang::StringLiteral *l) {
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

} // namespace opcode
