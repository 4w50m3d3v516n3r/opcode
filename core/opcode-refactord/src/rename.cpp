#include "rename.h"

#include "ast.h"

#include <clang/AST/RecursiveASTVisitor.h>

#include <clang/AST/ASTContext.h>
#include <clang/AST/DeclCXX.h>
#include <clang/AST/DeclTemplate.h>
#include <clang/Basic/IdentifierTable.h>
#include <clang/Basic/SourceManager.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Frontend/FrontendAction.h>
#include <clang/Index/IndexDataConsumer.h>
#include <clang/Index/IndexSymbol.h>
#include <clang/Index/IndexingAction.h>
#include <clang/Index/USRGeneration.h>
#include <clang/Lex/Lexer.h>
#include <clang/Lex/MacroArgs.h>
#include <clang/Lex/PPCallbacks.h>
#include <clang/Lex/Preprocessor.h>
#include <llvm/ADT/SmallString.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/MemoryBuffer.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <deque>
#include <functional>
#include <map>
#include <mutex>
#include <optional>
#include <set>
#include <thread>

namespace opcode {

namespace json = llvm::json;

namespace {

bool isIdentChar(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; }

bool isIdentifier(llvm::StringRef s) {
  if (s.empty() || std::isdigit(static_cast<unsigned char>(s[0])))
    return false;
  return std::all_of(s.begin(), s.end(), isIdentChar);
}

/// A file position: normalized file key and byte offset.
using Pos = std::pair<std::string, unsigned>;

enum class Spelling { File, MacroArg, MacroBody, Pasted, Macro };

struct Occurrence {
  Pos pos;            // where the name is spelled (the expansion, for Pasted)
  Spelling spelling;
  std::string usr;
  std::string name;
  Pos decl;           // the canonical declaration's name
  bool declaration = false;
  std::string macro;  // the macro whose body or pasting produced it
  // A declaration's whole text (safe delete): [extentBegin, extentEnd) in
  // pos's file, and why it cannot be deleted alone ("" when it can).
  unsigned extentBegin = 0, extentEnd = 0;
  std::string undeletable;
  // A type alias's declaration (inline): the type as written, its canonical
  // spelling, and why it cannot be inlined ("" when it can). For
  // `typedef struct S {…} T;` (ownsTag) the declaration stays as the
  // struct's: the "typedef" and the declarator are removed instead.
  std::string aliased, canonical, notInlinable;
  bool ownsTag = false;
  unsigned typedefBegin = 0, typedefEnd = 0, declaratorBegin = 0, declaratorEnd = 0;
};

struct ParseResult {
  std::string config;
  std::string file;
  bool ok = false;
  bool newNameIsKeyword = false;
  std::vector<Occurrence> occurrences;
  std::vector<std::pair<std::string, std::string>> edges;
  std::map<std::string, std::string> overloadKey; // function USR → scope
  std::map<std::string, std::string> kind;        // USR → symbol kind
  std::map<std::string, std::vector<std::pair<unsigned, unsigned>>> skipped;
  // Identifiers spelled in an argument a macro turns into a string (#x):
  // where they are spelled → the macro.
  std::map<Pos, std::string> stringified;
  std::set<std::string> files;
  std::map<std::string, std::string> paths;       // key → path as Clang saw it
  std::vector<std::tuple<std::string, unsigned, std::string>> errors; // file key, line, message
  std::string failure;
};

std::optional<Pos> position(const clang::SourceManager &sm, clang::SourceLocation loc, ParseResult &r) {
  if (loc.isInvalid())
    return std::nullopt;
  auto [fid, offset] = sm.getDecomposedLoc(loc);
  auto entry = sm.getFileEntryRefForID(fid);
  if (!entry)
    return std::nullopt;
  llvm::SmallString<256> path(entry->getName());
  sm.getFileManager().makeAbsolutePath(path);
  std::string key = fileKey(path);
  r.paths.emplace(key, std::string(path.str()));
  return Pos{key, offset};
}

/// A type's canonical spelling, fully qualified (comparable across files).
std::string canonicalOf(const clang::ASTContext &ctx, clang::QualType t) {
  clang::PrintingPolicy policy(ctx.getLangOpts());
  policy.FullyQualifiedName = true;
  policy.SuppressScope = false;
  return t.getCanonicalType().getAsString(policy);
}

std::string nameOf(const clang::NamedDecl *d) {
  if (const auto *c = llvm::dyn_cast<clang::CXXConstructorDecl>(d))
    return c->getParent()->getName().str();
  if (const auto *c = llvm::dyn_cast<clang::CXXDestructorDecl>(d))
    return c->getParent()->getName().str();
  if (const auto *g = llvm::dyn_cast<clang::CXXDeductionGuideDecl>(d))
    return g->getDeducedTemplate()->getName().str();
  if (d->getDeclName().isIdentifier())
    return d->getName().str();
  return {};
}

/// The declaration written in the source for `d`: the template pattern for
/// instantiations, the templated declaration for a template, the first
/// declaration.
const clang::NamedDecl *normalize(const clang::NamedDecl *d) {
  if (const auto *t = llvm::dyn_cast<clang::TemplateDecl>(d))
    if (const clang::NamedDecl *templated = t->getTemplatedDecl())
      d = templated;
  if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d)) {
    if (const clang::FunctionDecl *p = f->getTemplateInstantiationPattern(/*ForDefinition=*/false))
      d = p;
  } else if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(d)) {
    if (const clang::CXXRecordDecl *p = r->getTemplateInstantiationPattern())
      d = p;
  } else if (const auto *v = llvm::dyn_cast<clang::VarDecl>(d)) {
    if (const clang::VarDecl *p = v->getTemplateInstantiationPattern())
      d = p;
  } else if (const auto *e = llvm::dyn_cast<clang::EnumDecl>(d)) {
    if (const clang::EnumDecl *p = e->getTemplateInstantiationPattern())
      d = p;
  } else {
    // Members of an instantiated class: the pattern's member of that name.
    const clang::DeclContext *dc = d->getDeclContext();
    const clang::DeclContext *pattern = nullptr;
    if (const auto *r = llvm::dyn_cast<clang::CXXRecordDecl>(dc))
      pattern = r->getTemplateInstantiationPattern();
    else if (const auto *e = llvm::dyn_cast<clang::EnumDecl>(dc))
      pattern = e->getTemplateInstantiationPattern();
    if (pattern && pattern != dc && d->getDeclName())
      for (const clang::NamedDecl *m : pattern->lookup(d->getDeclName()))
        if (m->getKind() == d->getKind()) {
          d = m;
          break;
        }
  }
  return llvm::cast<clang::NamedDecl>(d->getCanonicalDecl());
}

std::string usrOf(const clang::Decl *d) {
  llvm::SmallString<128> buf;
  if (clang::index::generateUSRForDecl(d, buf))
    return {};
  return buf.str().str();
}

class Consumer : public clang::index::IndexDataConsumer {
public:
  Consumer(ParseResult &r, std::set<std::string> names) : r_(r), names_(std::move(names)) {}

  void initialize(clang::ASTContext &ctx) override { ctx_ = &ctx; }

  bool handleDeclOccurrence(const clang::Decl *d, clang::index::SymbolRoleSet roles,
                            llvm::ArrayRef<clang::index::SymbolRelation>, clang::SourceLocation loc,
                            ASTNodeInfo node) override {
    const auto *nd = llvm::dyn_cast_or_null<clang::NamedDecl>(d);
    if (!nd || loc.isInvalid() || !ctx_)
      return true;
    std::string name = nameOf(nd);
    if (!names_.count(name))
      return true;
    const clang::NamedDecl *norm = normalize(nd);
    std::string usr = usrOf(norm);
    if (usr.empty())
      return true;
    relate(norm, usr);

    const clang::SourceManager &sm = ctx_->getSourceManager();
    Occurrence o;
    o.usr = usr;
    o.name = name;
    o.declaration = roles & (static_cast<unsigned>(clang::index::SymbolRole::Declaration) |
                             static_cast<unsigned>(clang::index::SymbolRole::Definition));
    if (auto p = position(sm, sm.getFileLoc(norm->getLocation()), r_))
      o.decl = *p;
    if (!spell(sm, loc, name, o))
      return true;
    // `d` is the canonical declaration; the one written here is OrigD.
    const clang::Decl *written = node.OrigD ? node.OrigD : d;
    if (o.declaration && o.spelling == Spelling::File && loc == written->getLocation()) {
      extent(written, sm, o);
      if (const auto *t = llvm::dyn_cast<clang::TypedefNameDecl>(written))
        alias(t, sm, o);
    }
    r_.occurrences.push_back(std::move(o));
    return true;
  }

  bool handleMacroOccurrence(const clang::IdentifierInfo *name, const clang::MacroInfo *,
                             clang::index::SymbolRoleSet, clang::SourceLocation loc) override {
    if (!ctx_ || !name || !names_.count(name->getName().str()))
      return true;
    const clang::SourceManager &sm = ctx_->getSourceManager();
    Occurrence o;
    o.usr = "macro@" + name->getName().str();
    o.name = name->getName().str();
    o.spelling = Spelling::Macro;
    if (auto p = position(sm, sm.getSpellingLoc(loc), r_)) {
      o.pos = *p;
      r_.occurrences.push_back(std::move(o));
    }
    return true;
  }

  void finish() override { r_.ok = true; }

private:
  /// Where `loc` spells `name`; false for occurrences that do not spell it
  /// (implicit references at another token).
  /// The macro used where `loc` is expanded (the outermost one).
  static std::string expandedMacro(const clang::SourceManager &sm, clang::SourceLocation loc) {
    bool invalid = false;
    const char *c = sm.getCharacterData(sm.getExpansionLoc(loc), &invalid);
    std::string out;
    for (; !invalid && c && isIdentChar(*c); ++c)
      out += *c;
    return out;
  }

  bool spell(const clang::SourceManager &sm, clang::SourceLocation loc, const std::string &name, Occurrence &o) {
    clang::SourceLocation at = loc;
    if (loc.isFileID()) {
      o.spelling = Spelling::File;
    } else {
      clang::SourceLocation spelling = sm.getSpellingLoc(loc);
      o.macro = clang::Lexer::getImmediateMacroName(loc, sm, ctx_->getLangOpts()).str();
      if (sm.isWrittenInScratchSpace(spelling)) {
        o.spelling = Spelling::Pasted;
        o.macro = expandedMacro(sm, loc);
        auto p = position(sm, sm.getExpansionLoc(loc), r_);
        if (!p)
          return false;
        o.pos = *p;
        return true;
      }
      o.spelling = sm.isMacroArgExpansion(loc) ? Spelling::MacroArg : Spelling::MacroBody;
      at = spelling;
    }
    bool invalid = false;
    const char *c = sm.getCharacterData(at, &invalid);
    if (invalid || !c)
      return false;
    unsigned skip = 0;
    if (c[0] == '~') // destructor names
      for (skip = 1; c[skip] == ' ' || c[skip] == '\t'; ++skip) {
      }
    if (llvm::StringRef(c + skip).substr(0, name.size()) != name || isIdentChar(c[skip + name.size()])) {
      if (o.spelling == Spelling::MacroBody) {
        // Built from other tokens inside the macro.
        o.spelling = Spelling::Pasted;
        o.macro = expandedMacro(sm, loc);
        auto p = position(sm, sm.getExpansionLoc(loc), r_);
        if (!p)
          return false;
        o.pos = *p;
        return true;
      }
      return false;
    }
    auto p = position(sm, at, r_);
    if (!p)
      return false;
    o.pos = {p->first, p->second + skip};
    return true;
  }

  /// The declaration's whole text, from its template header (if any) to its
  /// last token, and whether it can be deleted on its own.
  void extent(const clang::Decl *d, const clang::SourceManager &sm, Occurrence &o) {
    const clang::Decl *outer = d;
    if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d))
      if (const auto *t = f->getDescribedFunctionTemplate())
        outer = t;
    if (const auto *c = llvm::dyn_cast<clang::CXXRecordDecl>(d))
      if (const auto *t = c->getDescribedClassTemplate())
        outer = t;
    if (const auto *v = llvm::dyn_cast<clang::VarDecl>(d))
      if (const auto *t = v->getDescribedVarTemplate())
        outer = t;
    if (const auto *a = llvm::dyn_cast<clang::TypeAliasDecl>(d))
      if (const auto *t = a->getDescribedAliasTemplate())
        outer = t;
    if (d->isImplicit())
      return;
    if (llvm::isa<clang::EnumConstantDecl>(d))
      o.undeletable = "it is an enumerator";
    else if (llvm::isa<clang::ParmVarDecl>(d))
      o.undeletable = "it is a parameter";
    else if (llvm::isa<clang::NamespaceDecl, clang::NamespaceAliasDecl, clang::UsingDecl, clang::UsingShadowDecl,
                       clang::LabelDecl, clang::BindingDecl, clang::TemplateTypeParmDecl,
                       clang::NonTypeTemplateParmDecl, clang::TemplateTemplateParmDecl>(d))
      o.undeletable = "safe delete does not handle this kind of declaration";
    else if (d->getFriendObjectKind() != clang::Decl::FOK_None)
      o.undeletable = "it is declared as a friend";
    else if (const auto *v = llvm::dyn_cast<clang::VarDecl>(d);
             v && v->getInit() && v->getInit()->HasSideEffects(*ctx_))
      o.undeletable = "its initializer has side effects";
    if (llvm::isa<clang::DeclaratorDecl>(d) && !llvm::isa<clang::FunctionDecl>(d))
      for (const clang::Decl *sibling : d->getDeclContext()->decls())
        if (sibling != d && sibling->getBeginLoc() == d->getBeginLoc())
          o.undeletable = "it is declared together with other names";
    clang::SourceRange range = outer->getSourceRange();
    if (range.getBegin().isMacroID() || range.getEnd().isMacroID()) {
      if (o.undeletable.empty())
        o.undeletable = "it is written by a macro";
      return;
    }
    clang::SourceLocation end = clang::Lexer::getLocForEndOfToken(range.getEnd(), 0, sm, ctx_->getLangOpts());
    auto b = sm.getDecomposedLoc(range.getBegin());
    auto e = sm.getDecomposedLoc(end);
    auto at = sm.getDecomposedLoc(sm.getFileLoc(d->getLocation()));
    if (b.first != e.first || b.first != at.first || e.second < b.second)
      return;
    o.extentBegin = b.second;
    o.extentEnd = e.second;
  }

  /// What inlining the type alias `t` replaces its uses with, or why it
  /// cannot be inlined.
  void alias(const clang::TypedefNameDecl *t, const clang::SourceManager &sm, Occurrence &o) {
    const clang::LangOptions &lo = ctx_->getLangOpts();
    clang::QualType u = t->getUnderlyingType();
    const clang::Type *ty = u.getTypePtr();
    const auto *tag = llvm::dyn_cast<clang::TagType>(ty);
    clang::TypeLoc tl = t->getTypeSourceInfo()->getTypeLoc();
    clang::SourceRange range = tl.getSourceRange();
    std::string name = t->getName().str();
    std::string &why = o.notInlinable;
    bool together = false;
    for (const clang::Decl *sibling : t->getDeclContext()->decls())
      if (sibling != t && !sibling->isImplicit() && sibling->getBeginLoc() == t->getBeginLoc() &&
          !llvm::isa<clang::TagDecl>(sibling))
        together = true;
    if (const auto *a = llvm::dyn_cast<clang::TypeAliasDecl>(t); a && a->getDescribedAliasTemplate())
      why = "it is an alias template";
    else if (u->isDependentType())
      why = "its type depends on a template parameter";
    else if (u.hasLocalQualifiers())
      why = "its type is const or volatile";
    else if (llvm::isa<clang::PointerType, clang::ReferenceType, clang::ArrayType, clang::FunctionType,
                       clang::MemberPointerType, clang::ParenType, clang::BlockPointerType>(ty))
      why = "its type is a pointer, reference, array or function type: declarations such as 'const " + name +
            " x' or '" + name + " a, b' would change meaning";
    else if (tag && !tag->getDecl()->getIdentifier())
      why = "it names an unnamed " + tag->getDecl()->getKindName().str() + ", which has no other name";
    else if (together)
      why = "it is declared together with other names";
    else if (range.isInvalid() || range.getBegin().isMacroID() || range.getEnd().isMacroID() ||
             t->getBeginLoc().isMacroID())
      why = "its type is written by a macro";
    if (!why.empty())
      return;
    o.canonical = canonicalOf(*ctx_, u);
    auto offset = [&](clang::SourceLocation loc) { return sm.getDecomposedLoc(sm.getFileLoc(loc)).second; };
    if (tag && tag->isTagOwned()) {
      // typedef struct S {…} T;  →  struct S {…};  and every T → S (C: struct S).
      const clang::TagDecl *d = tag->getDecl();
      o.ownsTag = true;
      o.aliased = lo.CPlusPlus ? d->getName().str() : d->getKindName().str() + " " + d->getName().str();
      bool invalid = false;
      llvm::StringRef buffer = sm.getBufferData(sm.getFileID(sm.getFileLoc(t->getLocation())), &invalid);
      if (invalid) {
        why = "its declaration could not be read";
        return;
      }
      o.typedefBegin = offset(t->getBeginLoc());
      o.typedefEnd = o.typedefBegin + 7; // "typedef"
      while (o.typedefEnd < buffer.size() && (buffer[o.typedefEnd] == ' ' || buffer[o.typedefEnd] == '\t'))
        ++o.typedefEnd;
      if (!buffer.substr(o.typedefBegin).starts_with("typedef")) {
        why = "it is not declared with 'typedef' first";
        return;
      }
      o.declaratorBegin = offset(clang::Lexer::getLocForEndOfToken(d->getBraceRange().getEnd(), 0, sm, lo));
      o.declaratorEnd = offset(t->getLocation()) + static_cast<unsigned>(name.size());
      return;
    }
    o.aliased = clang::Lexer::getSourceText(clang::CharSourceRange::getTokenRange(range), sm, lo).str();
    if (o.aliased.empty())
      why = "its type could not be read";
  }

  void link(const std::string &usr, const clang::NamedDecl *other) {
    if (!other)
      return;
    std::string u = usrOf(normalize(other));
    if (!u.empty() && u != usr)
      r_.edges.push_back({usr, u});
  }

  void relate(const clang::NamedDecl *d, const std::string &usr) {
    if (!seen_.insert(usr).second)
      return;
    r_.kind[usr] = clang::index::getSymbolKindString(clang::index::getSymbolInfo(d).Kind).str();
    if (const auto *m = llvm::dyn_cast<clang::CXXMethodDecl>(d))
      for (const clang::CXXMethodDecl *o : m->overridden_methods())
        link(usr, o);
    if (llvm::isa<clang::CXXConstructorDecl, clang::CXXDestructorDecl>(d))
      link(usr, llvm::cast<clang::CXXMethodDecl>(d)->getParent());
    if (const auto *g = llvm::dyn_cast<clang::CXXDeductionGuideDecl>(d))
      link(usr, g->getDeducedTemplate());
    if (const auto *s = llvm::dyn_cast<clang::ClassTemplateSpecializationDecl>(d))
      link(usr, s->getSpecializedTemplate());
    if (const auto *s = llvm::dyn_cast<clang::VarTemplateSpecializationDecl>(d))
      link(usr, s->getSpecializedTemplate());
    if (const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d)) {
      if (const clang::FunctionTemplateDecl *primary = f->getPrimaryTemplate())
        link(usr, primary);
      if (!llvm::isa<clang::CXXConstructorDecl, clang::CXXDestructorDecl, clang::CXXDeductionGuideDecl>(f)) {
        const clang::DeclContext *dc = f->getDeclContext()->getRedeclContext();
        std::string scope = llvm::isa<clang::TranslationUnitDecl>(dc) ? "::" : usrOf(llvm::cast<clang::Decl>(dc));
        if (!f->isExternallyVisible())
          scope += "@" + r_.file;
        r_.overloadKey[usr] = scope;
      }
    }
  }

  ParseResult &r_;
  std::set<std::string> names_;
  std::set<std::string> seen_;
  clang::ASTContext *ctx_ = nullptr;
};

/// Inactive branches and the files a translation unit includes.
class Tracker : public clang::PPCallbacks {
public:
  Tracker(ParseResult &r, const clang::SourceManager &sm) : r_(r), sm_(sm) {}

  void FileChanged(clang::SourceLocation loc, FileChangeReason reason, clang::SrcMgr::CharacteristicKind,
                   clang::FileID) override {
    if (reason == EnterFile)
      if (auto p = position(sm_, loc, r_))
        r_.files.insert(p->first);
  }

  // A function-like macro that stringifies a parameter (#x, or MSVC's #@x):
  // the identifiers of that argument. Renaming one changes the string, so
  // the program's text, not only its names. Macros of system headers
  // (assert) are left out: they stringify for diagnostics.
  void MacroExpands(const clang::Token &name, const clang::MacroDefinition &md, clang::SourceRange,
                    const clang::MacroArgs *args) override {
    const clang::MacroInfo *mi = md.getMacroInfo();
    if (!mi || !args || !mi->isFunctionLike() || sm_.isInSystemHeader(mi->getDefinitionLoc()))
      return;
    std::set<unsigned> params;
    auto tokens = mi->tokens();
    for (size_t i = 0; i + 1 < tokens.size(); ++i)
      if (tokens[i].isOneOf(clang::tok::hash, clang::tok::hashat))
        if (const clang::IdentifierInfo *id = tokens[i + 1].getIdentifierInfo())
          if (int n = mi->getParameterNum(id); n >= 0)
            params.insert(static_cast<unsigned>(n));
    for (unsigned n : params) {
      if (n >= args->getNumMacroArguments())
        continue;
      for (const clang::Token *t = args->getUnexpArgument(n); t && t->isNot(clang::tok::eof); ++t)
        if (t->getIdentifierInfo())
          if (auto p = position(sm_, sm_.getSpellingLoc(t->getLocation()), r_))
            r_.stringified.emplace(*p, name.getIdentifierInfo()->getName().str());
    }
  }

  void SourceRangeSkipped(clang::SourceRange range, clang::SourceLocation) override {
    auto b = position(sm_, range.getBegin(), r_);
    auto e = position(sm_, range.getEnd(), r_);
    if (b && e && b->first == e->first)
      r_.skipped[b->first].push_back({b->second, e->second});
  }

private:
  ParseResult &r_;
  const clang::SourceManager &sm_;
};

class Action : public clang::WrapperFrontendAction {
public:
  Action(std::unique_ptr<clang::FrontendAction> inner, ParseResult &r, std::string newName)
      : clang::WrapperFrontendAction(std::move(inner)), r_(r), newName_(std::move(newName)) {}

protected:
  bool BeginSourceFileAction(clang::CompilerInstance &ci) override {
    clang::Preprocessor &pp = ci.getPreprocessor();
    pp.addPPCallbacks(std::make_unique<Tracker>(r_, ci.getSourceManager()));
    r_.newNameIsKeyword = pp.getIdentifierInfo(newName_)->isKeyword(ci.getLangOpts());
    return clang::WrapperFrontendAction::BeginSourceFileAction(ci);
  }

private:
  ParseResult &r_;
  std::string newName_;
};

class Factory : public clang::tooling::FrontendActionFactory {
public:
  Factory(ParseResult &r, std::set<std::string> names, std::string newName)
      : r_(r), names_(std::move(names)), newName_(std::move(newName)) {}

  std::unique_ptr<clang::FrontendAction> create() override {
    clang::index::IndexingOptions opts;
    opts.SystemSymbolFilter = clang::index::IndexingOptions::SystemSymbolFilterKind::None;
    opts.IndexFunctionLocals = true;
    opts.IndexParametersInDeclarations = true;
    opts.IndexTemplateParameters = true;
    opts.IndexImplicitInstantiation = false;
    opts.IndexMacros = true;
    opts.IndexMacrosInPreprocessor = true;
    auto consumer = std::make_shared<Consumer>(r_, names_);
    return std::make_unique<Action>(clang::index::createIndexingAction(consumer, opts), r_, newName_);
  }

private:
  ParseResult &r_;
  std::set<std::string> names_;
  std::string newName_;
};

struct Task {
  std::string config;
  clang::tooling::CompilationDatabase *db;
  std::string file;
};

ParseResult parse(const Task &t, const std::vector<Overlay> &overlays, const std::set<std::string> &names,
                  const std::string &newName) {
  ParseResult r;
  r.config = t.config;
  r.file = t.file;
  clang::tooling::ClangTool tool(*t.db, {t.file}, std::make_shared<clang::PCHContainerOperations>(),
                                 overlayFileSystem(overlays));
  configureTool(tool);
  DiagnosticCollector diags;
  tool.setDiagnosticConsumer(&diags);
  Factory factory(r, names, newName);
  tool.run(&factory);
  for (const json::Value &v : diags.diagnostics) {
    const json::Object *d = v.getAsObject();
    if (!d || d->getString("severity") != "error")
      continue;
    r.errors.emplace_back(fileKey(d->getString("path").value_or("")),
                          static_cast<unsigned>(d->getInteger("line").value_or(0)),
                          d->getString("message").value_or("").str());
  }
  if (!r.ok && r.failure.empty())
    r.failure = "could not parse";
  r.files.insert(fileKey(t.file));
  return r;
}

/// Parses every task, `CPU cores / 2` at a time.
std::vector<ParseResult> parseAll(const std::vector<Task> &tasks, const std::vector<Overlay> &overlays,
                                  const std::set<std::string> &names, const std::string &newName,
                                  const std::atomic<bool> &cancelled) {
  std::vector<ParseResult> results(tasks.size());
  std::atomic<size_t> next{0};
  unsigned n = std::max(1u, std::thread::hardware_concurrency() / 2);
  n = std::min<unsigned>(n, static_cast<unsigned>(tasks.size()));
  std::vector<std::thread> threads;
  for (unsigned i = 0; i < n; ++i)
    threads.emplace_back([&] {
      for (size_t k; !cancelled && (k = next++) < tasks.size();)
        results[k] = parse(tasks[k], overlays, names, newName);
    });
  for (auto &t : threads)
    t.join();
  return results;
}

/// File contents: overlays first, then the disk (read once).
class Texts {
public:
  explicit Texts(const std::vector<Overlay> &overlays) {
    for (const auto &o : overlays)
      texts_[fileKey(o.path)] = o.text;
  }
  const std::string *get(const std::string &key, const std::string &path) {
    auto found = texts_.find(key);
    if (found != texts_.end())
      return &found->second;
    auto buf = llvm::MemoryBuffer::getFile(path, /*IsText=*/false, /*RequiresNullTerminator=*/false);
    if (!buf)
      return nullptr;
    return &(texts_[key] = (*buf)->getBuffer().str());
  }

private:
  std::map<std::string, std::string> texts_;
};

unsigned lineOf(const std::string &text, unsigned offset) {
  return 1 + static_cast<unsigned>(std::count(text.begin(), text.begin() + std::min<size_t>(offset, text.size()), '\n'));
}

enum class TokenKind { Code, Comment, String, Define, Other };

struct TextToken {
  unsigned offset;
  TokenKind kind;
};

void findWords(llvm::StringRef text, unsigned base, const std::string &name, TokenKind kind,
               std::vector<TextToken> &out) {
  for (size_t at = text.find(name); at != llvm::StringRef::npos; at = text.find(name, at + 1)) {
    bool before = at > 0 && isIdentChar(text[at - 1]);
    bool after = at + name.size() < text.size() && isIdentChar(text[at + name.size()]);
    if (!before && !after)
      out.push_back({base + static_cast<unsigned>(at), kind});
  }
}

/// Every whole-word `name` in `text`, by where it is: code, comment, string
/// literal, a #define body, or another directive.
std::vector<TextToken> scan(const std::string &text, const std::string &name, bool cxx) {
  clang::LangOptions lo;
  lo.CPlusPlus = lo.CPlusPlus11 = lo.CPlusPlus14 = lo.CPlusPlus17 = lo.CPlusPlus20 = cxx;
  lo.RawStringLiterals = cxx;
  lo.C99 = lo.C11 = !cxx;
  lo.LineComment = true;
  lo.Digraphs = true;
  const char *begin = text.data();
  clang::Lexer lex(clang::SourceLocation(), lo, begin, begin, begin + text.size());
  lex.SetCommentRetentionState(true);
  enum { None, Hash, DefineName, DefineBody, Directive } dir = None;
  std::vector<TextToken> out;
  clang::Token tok;
  for (;;) {
    bool last = lex.LexFromRawLexer(tok);
    if (tok.is(clang::tok::eof))
      break;
    unsigned end = static_cast<unsigned>(lex.getBufferLocation() - begin);
    unsigned start = end - tok.getLength();
    if (tok.isAtStartOfLine())
      dir = None;
    if (dir == None && tok.isAtStartOfLine() && tok.is(clang::tok::hash)) {
      dir = Hash;
    } else if (dir == Hash) {
      dir = tok.is(clang::tok::raw_identifier) && tok.getRawIdentifier() == "define" ? DefineName : Directive;
    } else if (tok.is(clang::tok::comment)) {
      findWords(llvm::StringRef(begin + start, tok.getLength()), start, name, TokenKind::Comment, out);
    } else if (clang::tok::isStringLiteral(tok.getKind()) || tok.is(clang::tok::char_constant)) {
      findWords(llvm::StringRef(begin + start, tok.getLength()), start, name, TokenKind::String, out);
    } else if (tok.is(clang::tok::raw_identifier)) {
      if (tok.getRawIdentifier() == name)
        out.push_back({start, dir == None ? TokenKind::Code : dir == DefineBody ? TokenKind::Define : TokenKind::Other});
      if (dir == DefineName)
        dir = DefineBody;
    }
    if (last)
      break;
  }
  return out;
}

struct Edit {
  unsigned offset;
  unsigned length;
  std::string text;
  std::string kind;
  bool selected;
};

/// `offset` after `edits` (sorted, non-overlapping) are applied.
unsigned mapOffset(const std::vector<Edit> &edits, unsigned offset) {
  long delta = 0;
  for (const Edit &e : edits) {
    if (e.offset >= offset)
      break;
    if (e.selected)
      delta += static_cast<long>(e.text.size()) - static_cast<long>(e.length);
  }
  return static_cast<unsigned>(static_cast<long>(offset) + delta);
}

std::string applyEdits(const std::string &text, const std::vector<Edit> &edits) {
  std::string out;
  unsigned at = 0;
  for (const Edit &e : edits) {
    if (!e.selected)
      continue;
    out.append(text, at, e.offset - at);
    out += e.text;
    at = e.offset + e.length;
  }
  out.append(text, at, std::string::npos);
  return out;
}

json::Object note(const std::string &code, const std::string &severity, const std::string &message,
                  const std::string &path = {}, std::optional<unsigned> offset = std::nullopt) {
  json::Object n{{"code", code}, {"severity", severity}, {"message", message}};
  if (!path.empty())
    n["path"] = path;
  if (offset)
    n["offset"] = static_cast<int64_t>(*offset);
  return n;
}

std::string replaceAll(std::string s, const std::string &from, const std::string &to) {
  for (size_t at = s.find(from); at != std::string::npos; at = s.find(from, at + to.size()))
    s.replace(at, from.size(), to);
  return s;
}


/// What a plan over the symbol at the cursor starts with: the name at the
/// cursor, the candidate files (the target first) and one task per file and
/// configuration.
struct Setup {
  std::vector<Overlay> overlays;
  std::unique_ptr<Texts> texts;
  std::string target, targetKey, name;
  int64_t cursor = 0;
  std::vector<std::string> files;
  std::set<std::string> fileKeys;
  std::map<std::string, std::string> display; // key → path to report
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  std::vector<Task> tasks;

  std::string pathOf(const std::string &key) const {
    auto found = display.find(key);
    return found != display.end() ? found->second : key;
  }
};

llvm::Expected<std::unique_ptr<Setup>> prepare(Engine &engine, const json::Object &params, const std::string &method) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  auto s = std::make_unique<Setup>();
  s->target = params.getString("file").value_or("").str();
  auto cursor = params.getInteger("offset");
  if (s->target.empty() || !cursor)
    return fail(method + " needs file and offset");
  s->cursor = *cursor;
  s->overlays = parseOverlays(params);
  s->texts = std::make_unique<Texts>(s->overlays);

  // The name: the identifier under the cursor.
  s->targetKey = fileKey(s->target);
  const std::string *targetText = s->texts->get(s->targetKey, s->target);
  if (!targetText)
    return fail("cannot read " + s->target);
  size_t b = std::min<size_t>(static_cast<size_t>(*cursor), targetText->size());
  size_t e = b;
  while (b > 0 && isIdentChar((*targetText)[b - 1]))
    --b;
  while (e < targetText->size() && isIdentChar((*targetText)[e]))
    ++e;
  s->name = targetText->substr(b, e - b);
  if (!isIdentifier(s->name))
    return fail("there is no name at the cursor");

  // Candidate files (the target first) × configurations.
  s->files.push_back(s->target);
  s->fileKeys.insert(s->targetKey);
  s->display.emplace(s->targetKey, s->target);
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString()) {
        std::string k = fileKey(*f);
        s->display.emplace(k, f->str());
        if (s->fileKeys.insert(k).second)
          s->files.push_back(f->str());
      }
  for (const auto &o : s->overlays)
    s->display.emplace(fileKey(o.path), o.path);
  std::vector<std::string> configs;
  if (const json::Array *list = params.getArray("configs"))
    for (const json::Value &v : *list)
      if (auto c = v.getAsString())
        configs.push_back(c->str());
  if (configs.empty())
    configs = engine.configs();
  if (configs.empty()) {
    s->fallback = fallbackDatabase(params.getString("driver").value_or(""));
    for (const auto &f : s->files)
      s->tasks.push_back({"", s->fallback.get(), f});
  } else {
    for (const auto &c : configs) {
      std::string error;
      clang::tooling::CompilationDatabase *db = engine.database(c, "", error);
      if (!db)
        return fail("configuration '" + c + "' has no compile database loaded");
      for (const auto &f : s->files)
        s->tasks.push_back({c, db, f});
    }
  }
  return std::move(s);
}

/// The USR of the symbol whose name is at the cursor ("" if none).
std::string findTarget(const std::vector<ParseResult> &before, const Setup &s) {
  for (const auto &r : before)
    for (const auto &o : r.occurrences)
      if (o.name == s.name && o.pos.first == s.targetKey && o.pos.second <= s.cursor &&
          s.cursor <= static_cast<int64_t>(o.pos.second + s.name.size()) &&
          (o.spelling == Spelling::File || o.spelling == Spelling::MacroArg || o.spelling == Spelling::Macro))
        return o.usr;
  return "";
}

/// The symbol: the component of `target` over the relations (and the
/// overloads, on request). Fills `kinds` (USR → symbol kind).
std::set<std::string> componentOf(const std::vector<ParseResult> &before, const std::string &target, bool overloads,
                                  std::map<std::string, std::string> &kinds) {
  std::map<std::string, std::set<std::string>> graph;
  std::map<std::string, std::string> overloadKey;
  for (const auto &r : before) {
    for (const auto &[a, c] : r.edges) {
      graph[a].insert(c);
      graph[c].insert(a);
    }
    overloadKey.insert(r.overloadKey.begin(), r.overloadKey.end());
    kinds.insert(r.kind.begin(), r.kind.end());
  }
  std::set<std::string> symbol{target};
  for (bool grew = true; grew;) {
    grew = false;
    std::deque<std::string> queue(symbol.begin(), symbol.end());
    while (!queue.empty()) {
      std::string u = queue.front();
      queue.pop_front();
      for (const auto &v : graph[u])
        if (symbol.insert(v).second) {
          queue.push_back(v);
          grew = true;
        }
    }
    if (overloads) {
      std::set<std::string> scopes;
      for (const auto &u : symbol)
        if (overloadKey.count(u))
          scopes.insert(overloadKey[u]);
      for (const auto &[u, scope] : overloadKey)
        if (scopes.count(scope) && symbol.insert(u).second)
          grew = true;
    }
  }
  return symbol;
}

/// "file.cpp:12" for a position.
std::string whereOf(Setup &s, const Pos &p) {
  const std::string *t = s.texts->get(p.first, s.pathOf(p.first));
  return llvm::sys::path::filename(s.pathOf(p.first)).str() + ":" + std::to_string(t ? lineOf(*t, p.second) : 0);
}

/// Up to eight positions, "a.cpp:1, b.h:2, …".
std::string listOf(Setup &s, const std::set<Pos> &ps) {
  std::string out;
  size_t n = 0;
  for (const auto &p : ps) {
    if (n++ == 8) {
      out += ", …";
      break;
    }
    out += (out.empty() ? "" : ", ") + whereOf(s, p);
  }
  return out;
}

/// The name in text the indexer did not explain (`covered` are the places it
/// did), by why: a macro definition, an inactive #if branch, or a name it
/// could not resolve (a dependent name in a template). Skips `skip`.
std::map<std::string, std::set<Pos>> unexplained(const std::vector<ParseResult> &before, Setup &s,
                                                 const std::set<std::string> &keys, const std::set<Pos> &covered,
                                                 const std::function<bool(const Pos &)> &skip) {
  std::map<std::string, std::set<Pos>> maybe;
  for (const auto &key : keys) {
    const std::string *text = s.texts->get(key, s.pathOf(key));
    if (!text)
      continue;
    bool cxx = !llvm::StringRef(key).ends_with(".c");
    for (const TextToken &t : scan(*text, s.name, cxx)) {
      Pos p{key, t.offset};
      if (covered.count(p) || skip(p))
        continue;
      if (t.kind == TokenKind::Define) {
        maybe["in a macro definition"].insert(p);
      } else if (t.kind == TokenKind::Code) {
        bool active = false;
        for (const auto &r : before) {
          if (!r.ok || !r.files.count(key))
            continue;
          auto sk = r.skipped.find(key);
          bool skipped = sk != r.skipped.end() &&
                         std::any_of(sk->second.begin(), sk->second.end(), [&](const std::pair<unsigned, unsigned> &x) {
                           return x.first <= t.offset && t.offset < x.second;
                         });
          if (!skipped)
            active = true;
        }
        maybe[active ? "where it could not be resolved (a dependent name in a template)"
                     : "in an inactive #if branch"]
            .insert(p);
      }
    }
  }
  return maybe;
}

using Errors = std::vector<std::tuple<std::string, unsigned, std::string>>;

/// A `newError` warning for every error in `after[i]` that `before[i]` did
/// not have (by file and message: lines move).
void newErrorNotes(const std::vector<ParseResult> &before, const std::vector<Errors> &after, Setup &s,
                   const std::string &prefix, json::Array &notes, std::set<std::string> &reported) {
  for (size_t i = 0; i < before.size() && i < after.size(); ++i) {
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[f, line, msg] : before[i].errors)
      old.insert({f, msg});
    for (const auto &[f, line, msg] : after[i]) {
      auto found = old.find({f, msg});
      if (found != old.end()) {
        old.erase(found);
        continue;
      }
      std::string text = llvm::sys::path::filename(s.pathOf(f)).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(text).second)
        notes.push_back(note("newError", "warning", prefix + text, s.pathOf(f)));
    }
  }
}

} // namespace

llvm::Expected<json::Value> planRename(Engine &engine, const json::Object &params,
                                       const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string newName = params.getString("newName").value_or("").str();
  if (!params.getString("file") || !params.getInteger("offset"))
    return fail("rename/plan needs file and offset");
  if (!isIdentifier(newName))
    return fail("'" + newName + "' is not a valid identifier");
  bool overloads = params.getBoolean("overloads").value_or(false);
  bool comments = params.getBoolean("comments").value_or(false);
  bool strings = params.getBoolean("strings").value_or(false);
  auto prepared = prepare(engine, params, "rename/plan");
  if (!prepared)
    return prepared.takeError();
  Setup &s = **prepared;
  const std::vector<Overlay> &overlays = s.overlays;
  Texts &texts = *s.texts;
  const std::string oldName = s.name;
  const std::set<std::string> &fileKeys = s.fileKeys;
  std::map<std::string, std::string> &display = s.display;
  const std::vector<Task> &tasks = s.tasks;
  if (oldName == newName)
    return fail("the new name is the same as the old one");

  // Pass 1: every occurrence of anything named like the old or the new name.
  std::vector<ParseResult> before = parseAll(tasks, overlays, {oldName, newName}, newName, cancelled);
  if (cancelled)
    return fail("cancelled");
  for (const auto &r : before)
    for (const auto &[k, p] : r.paths)
      display.emplace(k, p);
  auto pathOf = [&](const std::string &key) {
    auto found = display.find(key);
    return found != display.end() ? found->second : key;
  };
  for (const auto &r : before)
    if (r.newNameIsKeyword)
      return fail("'" + newName + "' is a keyword");

  // The symbol under the cursor.
  std::string targetUsr = findTarget(before, s);
  if (targetUsr.empty()) {
    bool parsed = std::any_of(before.begin(), before.end(), [](const ParseResult &r) { return r.ok; });
    return fail(parsed ? "'" + oldName + "' at the cursor is not a symbol that can be renamed"
                       : "the file could not be parsed");
  }
  if (llvm::StringRef(targetUsr).starts_with("macro@"))
    return fail("renaming macros is not supported yet");
  std::map<std::string, std::string> kinds;
  std::set<std::string> symbol = componentOf(before, targetUsr, overloads, kinds);

  // Edits from the symbol's occurrences.
  std::map<std::string, std::map<unsigned, Edit>> edits; // file key → offset → edit
  std::set<Pos> covered;
  std::set<std::string> declarations;
  json::Array notes;
  std::map<std::string, std::set<Pos>> macroBodies;    // macro → body positions
  std::map<std::string, std::set<Pos>> pasted;         // macro → expansion positions
  std::map<std::string, std::set<Pos>> stringified;    // macro → argument positions
  for (const auto &r : before)
    for (const auto &o : r.occurrences) {
      if (o.name == oldName && o.spelling == Spelling::MacroArg && symbol.count(o.usr))
        if (auto m = r.stringified.find(o.pos); m != r.stringified.end())
          stringified[m->second].insert(o.pos);
      if (o.name != oldName)
        continue;
      if (o.spelling != Spelling::Pasted)
        covered.insert(o.pos);
      if (!symbol.count(o.usr))
        continue;
      if (o.declaration)
        declarations.insert(o.pos.first);
      switch (o.spelling) {
      case Spelling::File:
      case Spelling::MacroArg:
        edits[o.pos.first].emplace(o.pos.second, Edit{o.pos.second, static_cast<unsigned>(oldName.size()), newName,
                                                      o.spelling == Spelling::File ? "code" : "macroArg", true});
        break;
      case Spelling::MacroBody:
        edits[o.pos.first].emplace(o.pos.second,
                                   Edit{o.pos.second, static_cast<unsigned>(oldName.size()), newName, "macroBody", false});
        macroBodies[o.macro].insert(o.pos);
        break;
      case Spelling::Pasted:
        pasted[o.macro].insert(o.pos);
        break;
      case Spelling::Macro:
        break;
      }
    }

  auto where = [&](const Pos &p) {
    const std::string *t = texts.get(p.first, pathOf(p.first));
    return llvm::sys::path::filename(pathOf(p.first)).str() + ":" + std::to_string(t ? lineOf(*t, p.second) : 0);
  };
  for (const auto &[macro, positions] : macroBodies)
    notes.push_back(note("macro", "warning",
                         "'" + oldName + "' is used in the body of macro " + macro + " (" + where(*positions.begin()) +
                             "). Renaming it there changes every use of the macro, so that change is not checked; "
                             "check it if every use refers to this symbol.",
                         pathOf(positions.begin()->first), positions.begin()->second));
  for (const auto &[macro, positions] : stringified) {
    std::string at;
    for (const auto &p : positions)
      at += (at.empty() ? "" : ", ") + where(p);
    notes.push_back(note("macroStringified", "warning",
                         "Macro " + macro + " turns its argument '" + oldName + "' into a string (" + at +
                             "): after the rename the program prints or compares '" + newName +
                             "' there. Check that nothing depends on the old text.",
                         pathOf(positions.begin()->first), positions.begin()->second));
  }
  for (const auto &[macro, positions] : pasted) {
    std::string at;
    for (const auto &p : positions)
      at += (at.empty() ? "" : ", ") + where(p);
    notes.push_back(note("macro", "blocker",
                         "Macro " + macro + " builds the name '" + oldName + "' from other tokens (" + at +
                             "); it cannot be renamed automatically. Change the macro by hand.",
                         pathOf(positions.begin()->first), positions.begin()->second));
  }

  // The text the indexer did not explain: inactive branches, unresolved
  // names (dependent names in templates), macro definitions never expanded,
  // comments and strings.
  std::set<std::string> scanKeys(fileKeys.begin(), fileKeys.end());
  for (const auto &[k, es] : edits)
    scanKeys.insert(k);
  std::map<std::string, std::map<std::string, std::vector<unsigned>>> flagged; // kind → file → offsets
  for (const auto &key : scanKeys) {
    const std::string *text = texts.get(key, pathOf(key));
    if (!text)
      continue;
    bool cxx = !llvm::StringRef(key).ends_with(".c");
    for (const TextToken &t : scan(*text, oldName, cxx)) {
      Pos p{key, t.offset};
      if (covered.count(p) || edits[key].count(t.offset))
        continue;
      std::string kind;
      bool selected = false;
      if (t.kind == TokenKind::Comment && comments) {
        kind = "comment";
        selected = true;
      } else if (t.kind == TokenKind::String && strings) {
        kind = "string";
        selected = true;
      } else if (t.kind == TokenKind::Define) {
        kind = "macroDefinition";
      } else if (t.kind == TokenKind::Code) {
        bool included = false, active = false;
        for (const auto &r : before) {
          if (!r.ok || !r.files.count(key))
            continue;
          included = true;
          auto s = r.skipped.find(key);
          bool inside = s != r.skipped.end() &&
                        std::any_of(s->second.begin(), s->second.end(), [&](const std::pair<unsigned, unsigned> &range) {
                          return range.first <= t.offset && t.offset < range.second;
                        });
          if (!inside)
            active = true;
        }
        kind = included && !active ? "inactive" : "unresolved";
      } else {
        continue;
      }
      edits[key].emplace(t.offset, Edit{t.offset, static_cast<unsigned>(oldName.size()), newName, kind, selected});
      if (!selected)
        flagged[kind][key].push_back(t.offset);
    }
  }
  const std::map<std::string, std::pair<std::string, std::string>> explain{
      {"inactive",
       {"inactive", "is in code no configuration compiles (an inactive #if branch); it may or may not refer to this "
                    "symbol. Check the change if it does."}},
      {"unresolved",
       {"template", "could not be resolved to a declaration (a dependent name in a template, or code that does not "
                    "parse); it may refer to this symbol. Check the change if it does."}},
      {"macroDefinition",
       {"macro", "is in a macro definition that no parsed file expands. Check the change if the macro refers to "
                 "this symbol."}},
  };
  for (const auto &[kind, byFile] : flagged)
    for (const auto &[key, offsets] : byFile) {
      std::string lines;
      const std::string *text = texts.get(key, pathOf(key));
      for (unsigned off : offsets)
        lines += (lines.empty() ? "" : ", ") + std::to_string(text ? lineOf(*text, off) : 0);
      const auto &[code, why] = explain.at(kind);
      notes.push_back(note(code, "warning",
                           "'" + oldName + "' in " + llvm::sys::path::filename(pathOf(key)).str() + " (line" +
                               (offsets.size() > 1 ? "s " : " ") + lines + ") " + why,
                           pathOf(key), offsets.front()));
    }

  // Sorted edits per file.
  std::map<std::string, std::vector<Edit>> sorted;
  for (auto &[key, byOffset] : edits)
    for (auto &[off, edit] : byOffset)
      sorted[key].push_back(edit);

  // Pass 2: the renamed text. Every edited name must still refer to the
  // symbol, and every use of the new name to what it referred to before.
  std::vector<Overlay> after = overlays;
  for (const auto &[key, es] : sorted) {
    if (std::none_of(es.begin(), es.end(), [](const Edit &e) { return e.selected; }))
      continue;
    const std::string *text = texts.get(key, pathOf(key));
    if (!text)
      continue;
    std::string renamed = applyEdits(*text, es);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = renamed;
    else
      after.push_back({pathOf(key), renamed});
  }
  std::vector<ParseResult> renamed = parseAll(tasks, after, {newName}, newName, cancelled);
  if (cancelled)
    return fail("cancelled");
  auto mapPos = [&](const Pos &p) {
    auto found = sorted.find(p.first);
    return found == sorted.end() ? p : Pos{p.first, mapOffset(found->second, p.second)};
  };
  std::set<Pos> clashAt;
  for (size_t i = 0; i < tasks.size(); ++i) {
    const ParseResult &b1 = before[i], &a1 = renamed[i];
    if (!b1.ok || !a1.ok)
      continue;
    std::map<Pos, std::set<Pos>> expected, actual;
    for (const auto &o : b1.occurrences) {
      if (o.spelling == Spelling::Macro || o.spelling == Spelling::Pasted)
        continue;
      auto inFile = sorted.find(o.pos.first);
      bool edited = o.name == oldName && symbol.count(o.usr) && inFile != sorted.end() &&
                    std::any_of(inFile->second.begin(), inFile->second.end(),
                                [&](const Edit &e) { return e.selected && e.offset == o.pos.second; });
      if (edited || o.name == newName)
        expected[mapPos(o.pos)].insert(mapPos(o.decl));
    }
    for (const auto &o : a1.occurrences)
      if (o.name == newName && o.spelling != Spelling::Macro && o.spelling != Spelling::Pasted &&
          expected.count(o.pos))
        actual[o.pos].insert(o.decl);
    for (const auto &[pos, decls] : expected) {
      if (actual[pos] == decls || clashAt.count(pos))
        continue;
      clashAt.insert(pos);
      std::string other;
      for (const auto &d : actual[pos])
        if (!decls.count(d))
          other = where(Pos{d.first, d.second});
      // Positions are in the renamed text; lines did not change.
      std::string message =
          "'" + newName + "' at " + where(pos) +
          (other.empty() ? " would no longer refer to the same declaration"
                         : " would refer to the declaration at " + other + " instead") +
          ". Choose another name.";
      notes.push_back(note("clash", "blocker", message, pathOf(pos.first)));
    }
  }

  // Errors the rename adds (compared with the old name replaced).
  std::set<std::string> reported;
  for (size_t i = 0; i < tasks.size(); ++i) {
    std::set<std::tuple<std::string, unsigned, std::string>> old;
    for (const auto &[f, line, msg] : before[i].errors)
      old.insert({f, line, replaceAll(msg, oldName, newName)});
    for (const auto &err : renamed[i].errors) {
      if (old.count(err))
        continue;
      const auto &[f, line, msg] = err;
      std::string text = llvm::sys::path::filename(pathOf(f)).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(text).second)
        notes.push_back(note("newError", "warning", "After renaming: " + text, pathOf(f)));
    }
  }

  // Result.
  json::Array editList;
  for (const auto &[key, es] : sorted)
    for (const Edit &e : es)
      editList.push_back(json::Object{{"path", pathOf(key)},
                                      {"offset", static_cast<int64_t>(e.offset)},
                                      {"length", static_cast<int64_t>(e.length)},
                                      {"newText", e.text},
                                      {"kind", e.kind},
                                      {"selected", e.selected}});
  json::Array declList;
  for (const auto &k : declarations)
    declList.push_back(pathOf(k));
  json::Array parses;
  for (const auto &r : before)
    parses.push_back(json::Object{{"config", r.config},
                                  {"file", r.file},
                                  {"ok", r.ok},
                                  {"errors", static_cast<int64_t>(r.errors.size())}});
  return json::Object{
      {"symbol", json::Object{{"name", oldName},
                              {"newName", newName},
                              {"kind", kinds.count(targetUsr) ? kinds[targetUsr] : "symbol"},
                              {"declarations", std::move(declList)}}},
      {"edits", std::move(editList)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
  };
}


namespace {

/// [begin, end) of a declaration widened to whole lines: the `;` after it, a
/// trailing // comment, the comment lines directly above, and one of two
/// blank lines it would leave behind.
std::pair<unsigned, unsigned> widen(const std::string &t, unsigned begin, unsigned end) {
  auto blank = [](char c) { return c == ' ' || c == '\t'; };
  unsigned e = end;
  while (e < t.size() && blank(t[e]))
    ++e;
  if (e < t.size() && t[e] == ';')
    ++e;
  unsigned afterCode = e;
  while (e < t.size() && blank(t[e]))
    ++e;
  if (t.compare(e, 2, "//") == 0)
    while (e < t.size() && t[e] != '\n' && t[e] != '\r')
      ++e;
  bool lineEnds = e >= t.size() || t[e] == '\n' || t[e] == '\r';
  if (!lineEnds)
    return {begin, afterCode};
  unsigned lineStart = begin;
  while (lineStart > 0 && t[lineStart - 1] != '\n')
    --lineStart;
  for (unsigned i = lineStart; i < begin; ++i)
    if (!blank(t[i]))
      return {begin, afterCode};
  // Whole lines: the line break too.
  if (e < t.size() && t[e] == '\r')
    ++e;
  if (e < t.size() && t[e] == '\n')
    ++e;
  unsigned b = lineStart;
  // Comment lines directly above (// lines, or a /* */ block).
  for (;;) {
    if (b == 0)
      break;
    unsigned prevEnd = b - 1; // the '\n' ending the previous line
    unsigned prevStart = prevEnd;
    while (prevStart > 0 && t[prevStart - 1] != '\n')
      --prevStart;
    llvm::StringRef line = llvm::StringRef(t).slice(prevStart, prevEnd).trim();
    if (line.starts_with("//")) {
      b = prevStart;
      continue;
    }
    if (line.ends_with("*/")) {
      size_t open = llvm::StringRef(t).slice(0, prevEnd).rfind("/*");
      if (open == llvm::StringRef::npos)
        break;
      unsigned openLine = static_cast<unsigned>(open);
      while (openLine > 0 && t[openLine - 1] != '\n')
        --openLine;
      if (!llvm::StringRef(t).slice(openLine, open).trim().empty())
        break;
      b = openLine;
      continue;
    }
    break;
  }
  // A blank line before and after: keep one.
  auto blankLineAt = [&](unsigned at) {
    unsigned i = at;
    while (i < t.size() && blank(t[i]))
      ++i;
    return i < t.size() && (t[i] == '\n' || t[i] == '\r');
  };
  bool blankBefore = b == 0 || (b >= 2 && t[b - 1] == '\n' && (t[b - 2] == '\n' || (b >= 3 && t[b - 2] == '\r' && t[b - 3] == '\n')));
  if (blankBefore && blankLineAt(e)) {
    while (e < t.size() && blank(t[e]))
      ++e;
    if (e < t.size() && t[e] == '\r')
      ++e;
    if (e < t.size() && t[e] == '\n')
      ++e;
  } else if (blankBefore && e >= t.size() && b > 0) {
    // At the end of the file: no blank line left last.
    --b;
    if (b > 0 && t[b - 1] == '\r')
      --b;
  }
  return {b, e};
}

} // namespace

llvm::Expected<json::Value> planDelete(Engine &engine, const json::Object &params,
                                       const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  auto prepared = prepare(engine, params, "delete/plan");
  if (!prepared)
    return prepared.takeError();
  Setup &s = **prepared;
  const std::string name = s.name;

  std::vector<ParseResult> before = parseAll(s.tasks, s.overlays, {name}, name, cancelled);
  if (cancelled)
    return fail("cancelled");
  for (const auto &r : before)
    for (const auto &[k, p] : r.paths)
      s.display.emplace(k, p);
  std::string targetUsr = findTarget(before, s);
  if (targetUsr.empty()) {
    bool parsed = std::any_of(before.begin(), before.end(), [](const ParseResult &r) { return r.ok; });
    return fail(parsed ? "'" + name + "' at the cursor is not a symbol that can be deleted"
                       : "the file could not be parsed");
  }
  if (llvm::StringRef(targetUsr).starts_with("macro@"))
    return fail("deleting macros is not supported");
  std::map<std::string, std::string> kinds;
  std::set<std::string> symbol = componentOf(before, targetUsr, false, kinds);
  Texts &texts = *s.texts;
  auto where = [&](const Pos &p) {
    const std::string *t = texts.get(p.first, s.pathOf(p.first));
    return llvm::sys::path::filename(s.pathOf(p.first)).str() + ":" + std::to_string(t ? lineOf(*t, p.second) : 0);
  };
  json::Array notes;
  auto result = [&](json::Array edits) {
    json::Array declList, parses;
    std::set<std::string> declFiles;
    for (const auto &r : before) {
      for (const auto &o : r.occurrences)
        if (o.usr == targetUsr && o.declaration)
          declFiles.insert(o.pos.first);
      parses.push_back(json::Object{{"config", r.config},
                                    {"file", r.file},
                                    {"ok", r.ok},
                                    {"errors", static_cast<int64_t>(r.errors.size())}});
    }
    for (const auto &k : declFiles)
      declList.push_back(s.pathOf(k));
    return json::Object{
        {"symbol", json::Object{{"name", name},
                                {"newName", ""},
                                {"kind", kinds.count(targetUsr) ? kinds[targetUsr] : "symbol"},
                                {"declarations", std::move(declList)}}},
        {"edits", std::move(edits)},
        {"notes", std::move(notes)},
        {"parses", std::move(parses)},
    };
  };

  // The declarations to delete.
  struct Extent {
    unsigned begin, end;
  };
  std::map<std::string, std::vector<Extent>> extents; // file → extents
  std::set<std::string> undeletable;
  bool declared = false;
  for (const auto &r : before)
    for (const auto &o : r.occurrences) {
      if (o.usr != targetUsr || !o.declaration || o.name != name)
        continue;
      declared = true;
      if (!o.undeletable.empty()) {
        undeletable.insert(o.undeletable + " (" + where(o.pos) + ")");
        continue;
      }
      if (o.spelling != Spelling::File) {
        undeletable.insert("it is declared through a macro (" + where(o.pos) + ")");
        continue;
      }
      if (o.extentEnd > o.extentBegin)
        extents[o.pos.first].push_back({o.extentBegin, o.extentEnd});
      else
        undeletable.insert("the extent of its declaration could not be found (" + where(o.pos) + ")");
    }
  if (!declared)
    return fail("found no declaration of '" + name + "' to delete");
  for (const auto &why : undeletable)
    notes.push_back(note("undeletable", "blocker", "'" + name + "' cannot be deleted safely: " + why + "."));
  if (!undeletable.empty())
    return result({});
  // Outermost extents only, per file.
  for (auto &[key, list] : extents) {
    std::sort(list.begin(), list.end(),
              [](const Extent &a, const Extent &b) { return a.begin < b.begin || (a.begin == b.begin && a.end > b.end); });
    std::vector<Extent> outer;
    for (const auto &x : list)
      if (outer.empty() || x.begin >= outer.back().end)
        outer.push_back(x);
    list = outer;
  }
  auto inside = [&](const Pos &p) {
    auto found = extents.find(p.first);
    return found != extents.end() && std::any_of(found->second.begin(), found->second.end(), [&](const Extent &x) {
             return x.begin <= p.second && p.second < x.end;
           });
  };

  // Uses outside the deleted text: references, and related declarations
  // (overrides, specializations, a class's out-of-line members).
  std::set<Pos> uses, related, covered;
  for (const auto &r : before)
    for (const auto &o : r.occurrences) {
      if (o.name != name)
        continue;
      if (o.spelling != Spelling::Pasted)
        covered.insert(o.pos);
      if (!symbol.count(o.usr) || o.spelling == Spelling::Macro || inside(o.pos))
        continue;
      if (o.usr == targetUsr && o.declaration)
        continue;
      (o.usr != targetUsr && o.declaration ? related : uses).insert(o.pos);
    }
  // Text the indexer did not explain: inactive branches, dependent names,
  // macro definitions.
  std::set<std::string> scanKeys(s.fileKeys.begin(), s.fileKeys.end());
  for (const auto &[k, list] : extents)
    scanKeys.insert(k);
  std::map<std::string, std::set<Pos>> maybe = unexplained(before, s, scanKeys, covered, inside);
  auto list = [&](const std::set<Pos> &ps) { return listOf(s, ps); };
  if (!uses.empty())
    notes.push_back(note("used", "blocker",
                         "'" + name + "' is used " + std::to_string(uses.size()) +
                             (uses.size() == 1 ? " time: " : " times: ") + list(uses) + ". Remove the uses first.",
                         s.pathOf(uses.begin()->first), uses.begin()->second));
  if (!related.empty())
    notes.push_back(note("used", "blocker",
                         "Other declarations depend on '" + name + "' (overrides, specializations or members defined "
                             "outside it): " + list(related) + ".",
                         s.pathOf(related.begin()->first), related.begin()->second));
  for (const auto &[why, ps] : maybe)
    notes.push_back(note("maybeUsed", "blocker",
                         "'" + name + "' may be used " + why + ": " + list(ps) + ".", s.pathOf(ps.begin()->first),
                         ps.begin()->second));
  if (!uses.empty() || !related.empty() || !maybe.empty())
    return result({});

  // The deletions, and the text without them.
  json::Array edits;
  std::vector<Overlay> after = s.overlays;
  for (const auto &[key, list] : extents) {
    const std::string *text = texts.get(key, s.pathOf(key));
    if (!text)
      continue;
    std::vector<Edit> es;
    unsigned last = 0;
    for (const auto &x : list) {
      if (x.end > text->size())
        continue;
      auto [b, e] = widen(*text, x.begin, x.end);
      b = std::max(b, last);
      if (e <= b)
        continue;
      es.push_back({b, e - b, "", "code", true});
      last = e;
    }
    for (const auto &e : es)
      edits.push_back(json::Object{{"path", s.pathOf(key)},
                                   {"offset", static_cast<int64_t>(e.offset)},
                                   {"length", static_cast<int64_t>(e.length)},
                                   {"newText", ""},
                                   {"kind", "code"},
                                   {"selected", true}});
    std::string deleted = applyEdits(*text, es);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = deleted;
    else
      after.push_back({s.pathOf(key), deleted});
  }

  // Errors the deletion adds (by file and message: lines move).
  std::vector<ParseResult> checked = parseAll(s.tasks, after, {name}, name, cancelled);
  if (cancelled)
    return fail("cancelled");
  // Self-check: no declaration of the symbol is left.
  for (const auto &r : checked)
    for (const auto &o : r.occurrences)
      if (o.usr == targetUsr && o.declaration) {
        notes.push_back(note("incomplete", "blocker",
                             "After deleting, '" + name + "' is still declared at " + where(o.pos) +
                                 "; the deletion would be incomplete.",
                             s.pathOf(o.pos.first)));
        return result({});
      }
  std::set<std::string> reported;
  std::vector<Errors> errors(checked.size());
  for (size_t i = 0; i < checked.size(); ++i)
    errors[i] = checked[i].errors;
  newErrorNotes(before, errors, s, "After deleting: ", notes, reported);
  return result(std::move(edits));
}


namespace {

/// Where a use's qualifier ("ns::", "::", "typename S::") starts; `at` when
/// it has none. A qualifier after a template argument list stays.
unsigned qualifiedStart(const std::string &t, unsigned at) {
  auto space = [](char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; };
  unsigned b = at;
  for (;;) {
    unsigned p = b;
    while (p > 0 && space(t[p - 1]))
      --p;
    if (p < 2 || t[p - 1] != ':' || t[p - 2] != ':')
      break;
    p -= 2;
    unsigned q = p;
    while (q > 0 && space(t[q - 1]))
      --q;
    unsigned id = q;
    while (id > 0 && isIdentChar(t[id - 1]))
      --id;
    if (id == q) {
      if (q == 0 || t[q - 1] != '>')
        b = p; // a leading "::"
      break;
    }
    b = id;
  }
  if (b != at) {
    unsigned p = b;
    while (p > 0 && space(t[p - 1]))
      --p;
    if (p >= 8 && t.compare(p - 8, 8, "typename") == 0 && (p == 8 || !isIdentChar(t[p - 9])))
      b = p - 8;
  }
  return b;
}

/// After inlining a type alias: at every replaced place, whether a type
/// written there is the alias's type (2), or only other types are (1).
class AliasChecker : public clang::ASTConsumer {
public:
  AliasChecker(const std::map<Pos, std::string> &expected, std::map<Pos, int> &seen)
      : expected_(expected), seen_(seen) {}

  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct Visitor : clang::RecursiveASTVisitor<Visitor> {
      bool VisitTypeLoc(clang::TypeLoc tl) {
        clang::SourceLocation b = tl.getBeginLoc();
        if (b.isInvalid() || b.isMacroID())
          return true;
        const clang::SourceManager &sm = ctx->getSourceManager();
        auto [fid, offset] = sm.getDecomposedLoc(b);
        auto entry = sm.getFileEntryRefForID(fid);
        if (!entry)
          return true;
        llvm::SmallString<256> path(entry->getName());
        sm.getFileManager().makeAbsolutePath(path);
        auto found = expected->find(Pos{fileKey(path), offset});
        if (found == expected->end())
          return true;
        int &s = (*seen)[found->first];
        s = std::max(s, canonicalOf(*ctx, tl.getType()) == found->second ? 2 : 1);
        return true;
      }
      clang::ASTContext *ctx = nullptr;
      const std::map<Pos, std::string> *expected = nullptr;
      std::map<Pos, int> *seen = nullptr;
    } v;
    v.ctx = &ctx;
    v.expected = &expected_;
    v.seen = &seen_;
    v.TraverseAST(ctx);
  }

private:
  const std::map<Pos, std::string> &expected_;
  std::map<Pos, int> &seen_;
};

} // namespace

llvm::Expected<json::Value> planInlineType(Engine &engine, const json::Object &params,
                                           const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  auto prepared = prepare(engine, params, "inline/plan");
  if (!prepared)
    return prepared.takeError();
  Setup &s = **prepared;
  const std::string name = s.name;

  std::vector<ParseResult> before = parseAll(s.tasks, s.overlays, {name}, name, cancelled);
  if (cancelled)
    return fail("cancelled");
  for (const auto &r : before)
    for (const auto &[k, p] : r.paths)
      s.display.emplace(k, p);
  std::string targetUsr = findTarget(before, s);
  if (targetUsr.empty()) {
    bool parsed = std::any_of(before.begin(), before.end(), [](const ParseResult &r) { return r.ok; });
    return fail(parsed ? "'" + name + "' at the cursor is not a type alias" : "the file could not be parsed");
  }
  std::map<std::string, std::string> kinds;
  componentOf(before, targetUsr, false, kinds);
  Texts &texts = *s.texts;

  // The declarations: what the alias stands for, and why not.
  std::map<Pos, Occurrence> decls;
  std::set<std::string> whyNot;
  std::string aliased, canonical;
  for (const auto &r : before)
    for (const auto &o : r.occurrences) {
      if (o.usr != targetUsr || !o.declaration || o.name != name)
        continue;
      if (o.spelling != Spelling::File) {
        whyNot.insert("it is declared by a macro (" + whereOf(s, o.pos) + ")");
        continue;
      }
      if (!o.notInlinable.empty()) {
        whyNot.insert(o.notInlinable);
        continue;
      }
      if (o.aliased.empty())
        continue;
      if (canonical.empty()) {
        aliased = o.aliased;
        canonical = o.canonical;
      } else if (o.canonical != canonical) {
        whyNot.insert("it stands for different types (" + canonical + ", " + o.canonical +
                      ") in different configurations or declarations");
      }
      decls.emplace(o.pos, o);
    }
  if (!whyNot.empty())
    return fail("'" + name + "' cannot be inlined: " + *whyNot.begin() + ".");
  if (decls.empty())
    return fail("'" + name + "' is not a type alias; inlining " +
                (kinds.count(targetUsr) ? kinds[targetUsr] : std::string("this kind of symbol")) +
                " is not supported yet.");

  json::Array notes;
  auto result = [&](json::Array edits) {
    json::Array declList, parses;
    std::set<std::string> declFiles;
    for (const auto &[p, o] : decls)
      declFiles.insert(p.first);
    for (const auto &r : before)
      parses.push_back(json::Object{{"config", r.config},
                                    {"file", r.file},
                                    {"ok", r.ok},
                                    {"errors", static_cast<int64_t>(r.errors.size())}});
    for (const auto &k : declFiles)
      declList.push_back(s.pathOf(k));
    return json::Object{
        {"symbol", json::Object{{"name", name},
                                {"newName", ""},
                                {"kind", kinds.count(targetUsr) ? kinds[targetUsr] : "type-alias"},
                                {"declarations", std::move(declList)}}},
        {"edits", std::move(edits)},
        {"notes", std::move(notes)},
        {"parses", std::move(parses)},
    };
  };

  // The declarations go: whole lines, or for `typedef struct S {…} T;` the
  // "typedef" and the declarator.
  std::map<std::string, std::vector<Edit>> changes; // file → edits
  std::map<std::string, std::vector<std::pair<unsigned, unsigned>>> removed;
  for (const auto &[p, o] : decls) {
    const std::string *text = texts.get(p.first, s.pathOf(p.first));
    if (!text)
      return fail("cannot read " + s.pathOf(p.first));
    if (o.ownsTag) {
      changes[p.first].push_back({o.typedefBegin, o.typedefEnd - o.typedefBegin, "", "code", true});
      changes[p.first].push_back({o.declaratorBegin, o.declaratorEnd - o.declaratorBegin, "", "code", true});
      continue;
    }
    if (o.extentEnd <= o.extentBegin || o.extentEnd > text->size())
      return fail("the extent of the declaration at " + whereOf(s, p) + " could not be found");
    auto [b, e] = widen(*text, o.extentBegin, o.extentEnd);
    changes[p.first].push_back({b, e - b, "", "code", true});
    removed[p.first].push_back({b, e});
  }
  auto inside = [&](const Pos &p) {
    auto found = removed.find(p.first);
    return found != removed.end() &&
           std::any_of(found->second.begin(), found->second.end(),
                       [&](const std::pair<unsigned, unsigned> &x) { return x.first <= p.second && p.second < x.second; });
  };

  // The uses.
  std::set<Pos> uses, inMacros, covered;
  for (const auto &r : before)
    for (const auto &o : r.occurrences) {
      if (o.name != name)
        continue;
      if (o.spelling != Spelling::Pasted)
        covered.insert(o.pos);
      if (o.usr != targetUsr || o.declaration || o.spelling == Spelling::Macro || inside(o.pos))
        continue;
      (o.spelling == Spelling::File ? uses : inMacros).insert(o.pos);
    }
  std::set<std::string> scanKeys(s.fileKeys.begin(), s.fileKeys.end());
  for (const auto &[k, list] : changes)
    scanKeys.insert(k);
  std::map<std::string, std::set<Pos>> maybe = unexplained(before, s, scanKeys, covered, inside);
  if (!inMacros.empty())
    notes.push_back(note("macro", "blocker",
                         "'" + name + "' is used through a macro: " + listOf(s, inMacros) +
                             ". Replace it there by hand first.",
                         s.pathOf(inMacros.begin()->first), inMacros.begin()->second));
  for (const auto &[why, ps] : maybe)
    notes.push_back(note("maybeUsed", "blocker", "'" + name + "' may be used " + why + ": " + listOf(s, ps) + ".",
                         s.pathOf(ps.begin()->first), ps.begin()->second));
  if (!inMacros.empty() || !maybe.empty())
    return result({});

  for (const auto &p : uses) {
    const std::string *text = texts.get(p.first, s.pathOf(p.first));
    if (!text)
      continue;
    unsigned b = qualifiedStart(*text, p.second);
    unsigned e = p.second + static_cast<unsigned>(name.size());
    changes[p.first].push_back({b, e - b, aliased, "code", true});
  }

  // The edits, the text after them, and where each replacement lands.
  json::Array edits;
  std::vector<Overlay> after = s.overlays;
  std::map<Pos, std::string> expected;
  for (auto &[key, es] : changes) {
    const std::string *text = texts.get(key, s.pathOf(key));
    if (!text)
      continue;
    std::sort(es.begin(), es.end(), [](const Edit &a, const Edit &b) { return a.offset < b.offset; });
    long delta = 0;
    for (const Edit &e : es) {
      if (!e.text.empty())
        expected[Pos{key, static_cast<unsigned>(static_cast<long>(e.offset) + delta)}] = canonical;
      delta += static_cast<long>(e.text.size()) - static_cast<long>(e.length);
      edits.push_back(json::Object{{"path", s.pathOf(key)},
                                   {"offset", static_cast<int64_t>(e.offset)},
                                   {"length", static_cast<int64_t>(e.length)},
                                   {"newText", e.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    }
    std::string changed = applyEdits(*text, es);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = changed;
    else
      after.push_back({s.pathOf(key), changed});
  }

  // Every replaced place names the same type; nothing new fails to compile.
  std::map<Pos, int> seen;
  std::vector<Errors> errors(s.tasks.size());
  for (size_t i = 0; i < s.tasks.size() && !cancelled; ++i) {
    if (!before[i].ok)
      continue;
    errors[i] = ast::run(ast::Task{s.tasks[i].config, s.tasks[i].db}, s.tasks[i].file, after,
                         [&] { return std::make_unique<AliasChecker>(expected, seen); });
  }
  if (cancelled)
    return fail("cancelled");
  std::set<Pos> clashes;
  for (const auto &[p, state] : seen)
    if (state == 1)
      clashes.insert(p);
  if (!clashes.empty())
    notes.push_back(note("clash", "blocker",
                         "'" + aliased + "' would name another type than '" + name + "' at " +
                             std::to_string(clashes.size()) + (clashes.size() == 1 ? " place" : " places") +
                             " (another declaration is found there, or a qualifier is needed).",
                         s.pathOf(clashes.begin()->first)));
  std::set<std::string> reported;
  newErrorNotes(before, errors, s, "After inlining: ", notes, reported);
  if (!reported.empty())
    notes.push_back(note("compile", "blocker", "The inlined code does not compile (" + *reported.begin() + ").",
                         s.target));
  return result(std::move(edits));
}

} // namespace opcode
