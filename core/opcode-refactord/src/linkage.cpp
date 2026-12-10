// Linkage and opaque handles (R2, ADR-025).
#include "linkage.h"

#include "ast.h"
#include "move_internal.h"
#include "recheck.h"

#include <clang/AST/RecursiveASTVisitor.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Lex/Lexer.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <map>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;

namespace {

std::string pathOf(const clang::SourceManager &sm, clang::SourceLocation loc) {
  auto e = sm.getFileEntryRefForID(sm.getFileID(sm.getFileLoc(loc)));
  if (!e)
    return {};
  llvm::SmallString<256> path(e->getName());
  sm.getFileManager().makeAbsolutePath(path);
  return path.str().str();
}

std::string at(const std::string &path, unsigned line) {
  return llvm::sys::path::filename(path).str() + ":" + std::to_string(line);
}

std::vector<std::string> candidates(const json::Object &params, const std::string &first) {
  std::vector<std::string> files{first};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto s = v.getAsString())
        if (std::none_of(files.begin(), files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(*s); }))
          files.push_back(s->str());
  return files;
}

// ---------------------------------------------------------------------------
// File-local linkage

struct Symbol {
  std::string name, usr, kind;
  unsigned line = 0;
  std::vector<unsigned> inserts; // where `static ` goes: each declaration in the file
};

/// The main file's external definitions that could be static.
class External : public clang::ASTConsumer {
public:
  explicit External(std::vector<Symbol> &out) : out_(out) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    auto inMain = [&](const clang::Decl *d) {
      clang::SourceLocation l = d->getLocation();
      return l.isValid() && !l.isMacroID() && sm.isInMainFile(l);
    };
    std::map<std::string, size_t> index;
    for (const clang::Decl *top : ctx.getTranslationUnitDecl()->decls()) {
      const auto *d = llvm::dyn_cast<clang::DeclaratorDecl>(top);
      if (!d || !inMain(d))
        continue;
      const auto *f = llvm::dyn_cast<clang::FunctionDecl>(d);
      const auto *v = llvm::dyn_cast<clang::VarDecl>(d);
      bool defines = f ? f->doesThisDeclarationHaveABody() : v && v->isThisDeclarationADefinition() != clang::VarDecl::DeclarationOnly;
      if (!defines || d->getFormalLinkage() != clang::Linkage::External)
        continue;
      if (f && (f->isMain() || f->isInlined() || f->getTemplatedKind() != clang::FunctionDecl::TK_NonTemplate))
        continue;
      if (v && (v->getDescribedVarTemplate() || v->isInline()))
        continue;
      // Declared anywhere but this file (a header): it is an interface.
      bool elsewhere = false;
      for (const clang::Decl *r : d->redecls())
        if (!inMain(r))
          elsewhere = true;
      if (elsewhere)
        continue;
      Symbol s;
      s.name = d->getNameAsString();
      s.usr = declUsr(d);
      s.kind = f ? "function" : "variable";
      s.line = sm.getPresumedLineNumber(d->getLocation());
      for (const clang::Decl *r : d->redecls()) {
        clang::SourceLocation b = r->getBeginLoc();
        if (b.isMacroID())
          continue;
        s.inserts.push_back(sm.getFileOffset(b));
      }
      std::sort(s.inserts.begin(), s.inserts.end());
      index[s.usr] = out_.size();
      out_.push_back(std::move(s));
    }
  }

private:
  std::vector<Symbol> &out_;
};

/// Where another unit declares or uses one of `usrs`.
class Uses : public clang::ASTConsumer {
public:
  Uses(const std::set<std::string> &usrs, std::map<std::string, std::string> &out) : usrs_(usrs), out_(out) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    struct V : clang::RecursiveASTVisitor<V> {
      Uses &self;
      clang::ASTContext &ctx;
      void hit(const clang::Decl *d, clang::SourceLocation loc) {
        const clang::SourceManager &sm = ctx.getSourceManager();
        if (!d || loc.isInvalid() || sm.isInMainFile(sm.getFileLoc(loc)) == false)
          return;
        std::string u = declUsr(d);
        if (self.usrs_.count(u) && !self.out_.count(u))
          self.out_[u] = at(pathOf(sm, loc), sm.getPresumedLineNumber(sm.getFileLoc(loc)));
      }
      bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
        hit(r->getDecl(), r->getLocation());
        return true;
      }
      bool VisitDeclaratorDecl(clang::DeclaratorDecl *d) {
        if (d->getDeclContext()->isFileContext())
          hit(d, d->getLocation());
        return true;
      }
    } v{{}, *this, ctx};
    v.TraverseDecl(ctx.getTranslationUnitDecl());
  }

private:
  const std::set<std::string> &usrs_;
  std::map<std::string, std::string> &out_;
};

struct Setup {
  std::vector<Overlay> overlays;
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  std::vector<Task> tasks;
  std::string file;
};

llvm::Expected<Setup> setupFor(Engine &engine, const json::Object &params, const char *method) {
  Setup s;
  s.file = params.getString("file").value_or("").str();
  if (s.file.empty())
    return llvm::createStringError(std::string(method) + " needs a file");
  s.overlays = parseOverlays(params);
  auto tasks = tasksFor(engine, params, s.fallback);
  if (!tasks)
    return tasks.takeError();
  if (tasks->empty())
    return llvm::createStringError("no configuration to parse in");
  s.tasks = std::move(*tasks);
  return s;
}

std::vector<Symbol> externals(Setup &s) {
  // Every configuration: a definition one of them hides is still there.
  std::map<std::string, Symbol> all;
  for (const Task &t : s.tasks) {
    std::vector<Symbol> found;
    run(t, s.file, s.overlays, [&] { return std::make_unique<External>(found); });
    for (Symbol &x : found)
      all.emplace(x.usr, std::move(x));
  }
  std::vector<Symbol> out;
  for (auto &[u, x] : all)
    out.push_back(std::move(x));
  std::sort(out.begin(), out.end(), [](const Symbol &a, const Symbol &b) { return a.line < b.line; });
  return out;
}

} // namespace

llvm::Expected<json::Value> describeLinkage(Engine &engine, const json::Object &params,
                                            const std::atomic<bool> &cancelled) {
  auto s = setupFor(engine, params, "linkage/describe");
  if (!s)
    return s.takeError();
  json::Array symbols;
  for (const Symbol &x : externals(*s))
    symbols.push_back(json::Object{{"name", x.name}, {"kind", x.kind}, {"line", static_cast<int64_t>(x.line)}});
  if (cancelled)
    return llvm::createStringError("cancelled");
  return json::Object{{"symbols", std::move(symbols)}};
}

llvm::Expected<json::Value> planLinkage(Engine &engine, const json::Object &params,
                                        const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto s = setupFor(engine, params, "linkage/plan");
  if (!s)
    return s.takeError();
  std::vector<Symbol> syms = externals(*s);
  if (const json::Array *names = params.getArray("names")) {
    std::set<std::string> wanted;
    for (const json::Value &v : *names)
      if (auto n = v.getAsString())
        wanted.insert(n->str());
    syms.erase(std::remove_if(syms.begin(), syms.end(), [&](const Symbol &x) { return !wanted.count(x.name); }),
               syms.end());
  }
  if (syms.empty())
    return fail("Nothing in this file has external linkage that it could lose.");
  std::set<std::string> usrs;
  for (const Symbol &x : syms)
    usrs.insert(x.usr);
  std::vector<std::string> files = candidates(params, s->file);
  const size_t nf = files.size();
  std::vector<std::map<std::string, std::string>> used(s->tasks.size() * nf);
  std::vector<std::vector<Error>> before(used.size());
  parallel(
      used.size(),
      [&](size_t i) {
        bool self = i % nf == 0;
        before[i] = run(s->tasks[i / nf], files[i % nf], s->overlays, [&]() -> std::unique_ptr<clang::ASTConsumer> {
          if (self)
            return std::make_unique<mv::Parse>();
          return std::make_unique<Uses>(usrs, used[i]);
        });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  std::map<std::string, std::string> elsewhere;
  for (const auto &m : used)
    for (const auto &[u, w] : m)
      elsewhere.emplace(u, w);
  json::Array notes;
  mv::Plan p;
  std::string path = s->file;
  p.file(path, fileText(s->overlays, path));
  size_t changed = 0;
  for (const Symbol &x : syms) {
    if (auto it = elsewhere.find(x.usr); it != elsewhere.end()) {
      notes.push_back(note("usedElsewhere", "warning",
                           "'" + x.name + "' stays external: it is used at " + it->second + ".", path));
      continue;
    }
    for (unsigned o : x.inserts)
      p.add(path, {o, 0, "static "});
    ++changed;
  }
  if (changed == 0)
    return fail("Every candidate is used in another file; nothing can become static.");
  notes.push_back(note("notSearched", "info",
                       "Only the files that name them were searched: a symbol reached through dlsym or from "
                       "assembly is not seen.",
                       path));
  std::string title = changed == 1 && syms.size() == 1 ? "Make '" + syms.front().name + "' file-local"
                                                       : "Make " + std::to_string(changed) + " definitions file-local";
  return finishPlan(p, s->tasks, files, s->overlays, before, std::move(notes),
                    json::Object{{"name", llvm::sys::path::filename(path).str()},
                                 {"newName", ""},
                                 {"kind", "linkage"},
                                 {"title", title}},
                    path, cancelled);
}

// ---------------------------------------------------------------------------
// Opaque handle

namespace {

struct Struct {
  bool found = false;
  std::string refuse, name, path, file;
  bool typedefd = false;        // `typedef struct [S] {...} S;`
  bool tagged = true;           // the struct has a tag
  std::string typedefName;
  unsigned begin = 0, end = 0;  // the definition's whole lines (its comment included)
  unsigned bodyBegin = 0, bodyEnd = 0; // `{ ... }` with the braces
  std::string indent;
};

class StructAt : public clang::ASTConsumer {
public:
  StructAt(Struct &out, unsigned offset) : out_(out), offset_(offset) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    for (const clang::Decl *d : ctx.getTranslationUnitDecl()->decls()) {
      clang::SourceRange r = d->getSourceRange();
      if (r.getBegin().isMacroID() || !sm.isInMainFile(r.getBegin()))
        continue;
      unsigned b = sm.getFileOffset(r.getBegin());
      unsigned e = sm.getFileOffset(clang::Lexer::getLocForEndOfToken(r.getEnd(), 0, sm, ctx.getLangOpts()));
      if (offset_ < b || offset_ > e)
        continue;
      const clang::RecordDecl *rec = nullptr;
      const clang::TypedefNameDecl *td = nullptr;
      if (const auto *x = llvm::dyn_cast<clang::RecordDecl>(d))
        rec = x;
      else if (const auto *t = llvm::dyn_cast<clang::TypedefNameDecl>(d)) {
        td = t;
        if (const auto *tt = t->getUnderlyingType()->getAs<clang::RecordType>())
          rec = tt->getDecl();
      }
      if (!rec || !rec->isThisDeclarationADefinition())
        continue;
      // A typedef with the definition inside: its own TagDecl comes first.
      if (!td) {
        const auto *next = llvm::dyn_cast_or_null<clang::TypedefNameDecl>(d->getNextDeclInContext());
        if (next && next->getUnderlyingType()->getAsRecordDecl() == rec &&
            sm.getFileOffset(next->getBeginLoc()) <= sm.getFileOffset(r.getBegin()))
          td = next;
      }
      describe(ctx, rec, td);
      return;
    }
  }

private:
  void describe(clang::ASTContext &ctx, const clang::RecordDecl *rec, const clang::TypedefNameDecl *td) {
    const clang::SourceManager &sm = ctx.getSourceManager();
    out_.found = true;
    out_.path = pathOf(sm, rec->getLocation());
    out_.file = fileKey(out_.path);
    if (!rec->isStruct() && !rec->isClass()) {
      out_.refuse = "it is not a struct";
      return;
    }
    if (const auto *cxx = llvm::dyn_cast<clang::CXXRecordDecl>(rec))
      if (cxx->getNumBases() || std::any_of(cxx->method_begin(), cxx->method_end(),
                                            [](const clang::CXXMethodDecl *m) { return !m->isImplicit(); }))
        out_.refuse = "it has member functions or bases: in C++ make it a class with a PIMPL instead";
    out_.tagged = rec->getIdentifier() != nullptr;
    out_.name = out_.tagged ? rec->getName().str() : (td ? td->getName().str() : "");
    if (td) {
      out_.typedefd = true;
      out_.typedefName = td->getName().str();
    }
    if (out_.name.empty()) {
      out_.refuse = "it has no name";
      return;
    }
    // The text to replace: the typedef or the struct, with the `;`.
    // `typedef struct S {...} S;`: the typedef starts first.
    clang::SourceLocation b = rec->getBeginLoc();
    if (td && !sm.isBeforeInTranslationUnit(b, td->getBeginLoc()))
      b = td->getBeginLoc();
    clang::SourceLocation e = (td ? static_cast<const clang::Decl *>(td) : rec)->getEndLoc();
    if (b.isMacroID() || e.isMacroID() || rec->getBraceRange().getBegin().isMacroID()) {
      out_.refuse = "it is written in a macro";
      return;
    }
    std::string text = sm.getBufferData(sm.getFileID(b)).str();
    unsigned bo = sm.getFileOffset(b);
    unsigned eo = sm.getFileOffset(clang::Lexer::getLocForEndOfToken(e, 0, sm, ctx.getLangOpts()));
    while (eo < text.size() && (text[eo] == ' ' || text[eo] == '\t'))
      ++eo;
    if (eo < text.size() && text[eo] == ';')
      ++eo;
    else {
      out_.refuse = "a variable is declared with it";
      return;
    }
    auto [wb, we] = mv::wholeLines(text, bo, eo);
    out_.begin = wb;
    out_.end = we;
    out_.indent = indentOf(text, bo);
    out_.bodyBegin = sm.getFileOffset(rec->getBraceRange().getBegin());
    out_.bodyEnd = sm.getFileOffset(rec->getBraceRange().getEnd()) + 1;
  }

  Struct &out_;
  unsigned offset_;
};

/// Where a definition goes in the source: after its last #include.
unsigned afterIncludes(const std::string &text) {
  unsigned at = 0, pos = 0;
  while (pos < text.size()) {
    unsigned e = static_cast<unsigned>(text.find('\n', pos));
    if (e == std::string::npos)
      e = static_cast<unsigned>(text.size());
    llvm::StringRef line = llvm::StringRef(text).slice(pos, e).trim();
    if (line.starts_with("#include") || line.starts_with("#pragma once"))
      at = e < text.size() ? e + 1 : e;
    pos = e + 1;
  }
  return at;
}

std::string lower(std::string s) {
  std::string out;
  for (size_t i = 0; i < s.size(); ++i) {
    char c = s[i];
    if (std::isupper(static_cast<unsigned char>(c))) {
      if (i > 0 && std::islower(static_cast<unsigned char>(s[i - 1])))
        out += '_';
      out += static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    } else
      out += c;
  }
  return out;
}

} // namespace

llvm::Expected<json::Value> planOpaque(Engine &engine, const json::Object &params, const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  auto s = setupFor(engine, params, "struct/opaque");
  if (!s)
    return s.takeError();
  auto offset = params.getInteger("offset");
  if (!offset)
    return fail("struct/opaque needs an offset");
  Struct st;
  std::vector<Error> first = run(s->tasks.front(), s->file, s->overlays,
                                 [&] { return std::make_unique<StructAt>(st, static_cast<unsigned>(*offset)); });
  if (cancelled)
    return fail("cancelled");
  if (!st.found)
    return fail("Place the cursor on the definition of a struct in a header.");
  if (!st.refuse.empty())
    return fail("Cannot make '" + st.name + "' opaque: " + st.refuse + ".");
  // The source: given, or the same name beside the header.
  std::string source = params.getString("source").value_or("").str();
  if (source.empty()) {
    for (const char *ext : {".c", ".cpp", ".cc", ".cxx"}) {
      llvm::SmallString<256> c(st.path);
      llvm::sys::path::replace_extension(c, ext);
      bool open = std::any_of(s->overlays.begin(), s->overlays.end(),
                              [&](const Overlay &o) { return fileKey(o.path) == fileKey(c.str().str()); });
      if (open || llvm::sys::fs::exists(c)) {
        source = c.str().str();
        break;
      }
    }
    if (source.empty())
      return fail("'" + llvm::sys::path::filename(st.path).str() +
                  "' has no source file of the same name; create it first (Create Matching Header/Source).");
  }
  if (fileKey(source) == st.file)
    return fail("The struct is already defined in its source file.");
  bool create = params.getBoolean("create").value_or(false);

  mv::Plan p;
  std::string h = fileText(s->overlays, st.path), c = fileText(s->overlays, source);
  p.file(st.path, h);
  p.file(source, c);
  std::string tag = st.tagged ? st.name : st.typedefName;
  std::string type = st.typedefd ? st.typedefName : "struct " + tag;
  std::string decl = st.indent + (st.typedefd ? "typedef struct " + tag + " " + st.typedefName + ";\n"
                                               : "struct " + tag + ";\n");
  std::string prefix = lower(st.typedefd ? st.typedefName : tag) + "_";
  std::string var = std::string(1, static_cast<char>(std::tolower(static_cast<unsigned char>(tag[0]))));
  if (create)
    decl += "\n" + st.indent + "/// A new " + type + ", zeroed, or NULL when out of memory.\n" + st.indent + type +
            " *" + prefix + "create(void);\n" + st.indent + "/// Frees what " + prefix + "create returned; NULL is " +
            "ignored.\n" + st.indent + "void " + prefix + "destroy(" + type + " *" + var + ");\n";
  // The definition as written, its comment included, from the struct keyword.
  std::string defText = h.substr(st.bodyBegin, st.bodyEnd - st.bodyBegin);
  std::string commentText;
  {
    unsigned b = st.begin;
    unsigned kw = static_cast<unsigned>(h.find(st.typedefd ? "typedef" : "struct", b));
    commentText = h.substr(b, lineStartOf(h, kw) - b);
  }
  std::string def = commentText + "struct " + tag + " " + defText + ";\n";
  if (create) {
    bool hasStdlib = c.find("<stdlib.h>") != std::string::npos || c.find("<cstdlib>") != std::string::npos;
    def += "\n" + type + " *" + prefix + "create(void) { return calloc(1, sizeof(" + type + ")); }\n\nvoid " + prefix +
           "destroy(" + type + " *" + var + ") { free(" + var + "); }\n";
    if (!hasStdlib)
      p.add(source, {afterIncludes(c), 0, "#include <stdlib.h>\n"});
  }
  unsigned where = afterIncludes(c);
  p.add(source, {where, 0, (where > 0 ? "\n" : "") + def});
  // The comment above the definition stays in the header too.
  // wholeLines takes a blank line after it along: keep it.
  if (st.end >= 2 && h.compare(st.end - 2, 2, "\n\n") == 0)
    decl += "\n";
  p.add(st.path, {st.begin, st.end - st.begin, commentText + decl});
  std::vector<std::string> files = candidates(params, s->file);
  if (std::none_of(files.begin(), files.end(), [&](const std::string &x) { return fileKey(x) == fileKey(source); }))
    files.push_back(source);
  const size_t nf = files.size();
  std::vector<std::vector<Error>> before(s->tasks.size() * nf);
  parallel(
      before.size(),
      [&](size_t i) {
        before[i] = i == 0 ? first
                           : run(s->tasks[i / nf], files[i % nf], s->overlays,
                                 [] { return std::make_unique<mv::Parse>(); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  return finishPlan(p, s->tasks, files, s->overlays, before, json::Array{},
                    json::Object{{"name", st.name},
                                 {"newName", st.name},
                                 {"kind", "struct"},
                                 {"title", "Make '" + st.name + "' an opaque handle"}},
                    st.path, cancelled);
}

} // namespace opcode
