#include "includes.h"

#include <clang/Basic/FileManager.h>
#include <clang/Basic/SourceManager.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Frontend/FrontendActions.h>
#include <clang/Lex/PPCallbacks.h>
#include <clang/Lex/Preprocessor.h>
#include <llvm/ADT/SmallString.h>
#include <llvm/Support/MemoryBuffer.h>
#include <llvm/Support/Path.h>

#include <algorithm>
#include <cctype>
#include <map>
#include <set>
#include <thread>

namespace opcode {

namespace json = llvm::json;
namespace path = llvm::sys::path;

namespace {

/// An #include seen by the preprocessor.
struct Directive {
  std::string file; // key of the including file
  std::string path; // its path as Clang names it (absolute)
  unsigned offset = 0, length = 0; // the "name" or <name>, delimiters included
  bool angled = false;
  bool macro = false; // #include MACRO
  std::string resolved, resolvedPath; // key and path of the included file
  std::string searchDir;              // key of the directory it was found in
  std::string searchDirPath;
};

struct Skipped {
  std::string file, path;
  unsigned begin = 0, end = 0;
};

struct Result {
  std::string config, file;
  bool ok = true;
  std::vector<std::string> errors;
  std::vector<Directive> directives;
  std::vector<Skipped> skipped;
};

class Callbacks : public clang::PPCallbacks {
public:
  Callbacks(Result &r, clang::SourceManager &sm) : r_(r), sm_(sm) {}

  void InclusionDirective(clang::SourceLocation hash, const clang::Token &, llvm::StringRef, bool angled,
                          clang::CharSourceRange range, clang::OptionalFileEntryRef file, llvm::StringRef searchPath,
                          llvm::StringRef, const clang::Module *, bool, clang::SrcMgr::CharacteristicKind) override {
    Directive d;
    d.angled = angled;
    d.macro = range.getBegin().isMacroID();
    clang::SourceLocation at = d.macro ? hash : range.getBegin();
    auto [fid, offset] = sm_.getDecomposedLoc(sm_.getFileLoc(at));
    clang::OptionalFileEntryRef includer = sm_.getFileEntryRefForID(fid);
    if (!includer)
      return;
    d.path = absolute(includer->getName());
    d.file = fileKey(d.path);
    d.offset = offset;
    if (!d.macro) {
      auto [efid, end] = sm_.getDecomposedLoc(range.getEnd());
      if (efid != fid || end < offset)
        return;
      d.length = end - offset;
    }
    if (file) {
      d.resolvedPath = absolute(file->getName());
      d.resolved = fileKey(d.resolvedPath);
    }
    if (!searchPath.empty()) {
      d.searchDirPath = absolute(searchPath);
      d.searchDir = fileKey(d.searchDirPath);
    }
    r_.directives.push_back(std::move(d));
  }

  void SourceRangeSkipped(clang::SourceRange range, clang::SourceLocation) override {
    auto [bfid, b] = sm_.getDecomposedLoc(sm_.getFileLoc(range.getBegin()));
    auto [efid, e] = sm_.getDecomposedLoc(sm_.getFileLoc(range.getEnd()));
    clang::OptionalFileEntryRef f = sm_.getFileEntryRefForID(bfid);
    if (!f || bfid != efid)
      return;
    std::string p = absolute(f->getName());
    r_.skipped.push_back({fileKey(p), p, b, e});
  }

private:
  /// Absolute against the tool's own working directory (not the process's).
  std::string absolute(llvm::StringRef name) {
    llvm::SmallString<256> p(name);
    sm_.getFileManager().makeAbsolutePath(p);
    path::remove_dots(p, /*remove_dot_dot=*/true);
    path::native(p);
    return p.str().str();
  }

  Result &r_;
  clang::SourceManager &sm_;
};

class Action : public clang::PreprocessOnlyAction {
public:
  explicit Action(Result &r) : r_(r) {}

protected:
  bool BeginSourceFileAction(clang::CompilerInstance &ci) override {
    ci.getPreprocessor().addPPCallbacks(std::make_unique<Callbacks>(r_, ci.getSourceManager()));
    return clang::PreprocessOnlyAction::BeginSourceFileAction(ci);
  }

private:
  Result &r_;
};

class Factory : public clang::tooling::FrontendActionFactory {
public:
  explicit Factory(Result &r) : r_(r) {}
  std::unique_ptr<clang::FrontendAction> create() override { return std::make_unique<Action>(r_); }

private:
  Result &r_;
};

struct Task {
  std::string config;
  clang::tooling::CompilationDatabase *db;
  std::string file;
};

Result preprocess(const Task &t, const std::vector<Overlay> &overlays) {
  Result r;
  r.config = t.config;
  r.file = t.file;
  clang::tooling::ClangTool tool(*t.db, {t.file}, std::make_shared<clang::PCHContainerOperations>(),
                                 overlayFileSystem(overlays));
  configureTool(tool);
  DiagnosticCollector diags;
  tool.setDiagnosticConsumer(&diags);
  Factory factory(r);
  r.ok = tool.run(&factory) == 0;
  for (const json::Value &v : diags.diagnostics)
    if (const json::Object *d = v.getAsObject(); d && d->getString("severity") == "error")
      r.errors.push_back(d->getString("message").value_or("").str());
  return r;
}

/// The path components of an absolute, normalized path.
std::vector<std::string> components(llvm::StringRef p) {
  std::vector<std::string> out;
  for (auto it = path::begin(p), end = path::end(p); it != end; ++it)
    if (*it != "/" && *it != "\\")
      out.push_back(it->str());
  return out;
}

bool sameComponent(const std::string &a, const std::string &b) {
#ifdef _WIN32
  return llvm::StringRef(a).equals_insensitive(b);
#else
  return a == b;
#endif
}

/// `target` relative to the directory `base`, with '/'; empty when they are
/// on different drives.
std::string relativeTo(llvm::StringRef target, llvm::StringRef base) {
  std::vector<std::string> t = components(target), b = components(base);
  if (t.empty() || b.empty() || !sameComponent(t[0], b[0]))
    return "";
  size_t common = 0;
  while (common < t.size() && common < b.size() && sameComponent(t[common], b[common]))
    ++common;
  std::string out;
  for (size_t i = common; i < b.size(); ++i)
    out += "../";
  for (size_t i = common; i < t.size(); ++i) {
    out += t[i];
    if (i + 1 < t.size())
      out += "/";
  }
  return out;
}

bool isUnder(const std::string &fileKey_, const std::string &dirKey) {
  return !dirKey.empty() && fileKey_.size() > dirKey.size() + 1 && fileKey_.compare(0, dirKey.size(), dirKey) == 0 &&
         path::is_separator(fileKey_[dirKey.size()]);
}

std::string normalized(llvm::StringRef p) {
  llvm::SmallString<256> s(p);
  llvm::sys::fs::make_absolute(s);
  path::remove_dots(s, /*remove_dot_dot=*/true);
  path::native(s);
  return s.str().str();
}

std::string parentOf(llvm::StringRef p) { return path::parent_path(p).str(); }

/// File contents: overlays first, then the disk.
class Texts {
public:
  explicit Texts(const std::vector<Overlay> &overlays) {
    for (const auto &o : overlays)
      texts_[fileKey(o.path)] = o.text;
  }
  const std::string *get(const std::string &key, const std::string &p) {
    auto it = texts_.find(key);
    if (it != texts_.end())
      return &it->second;
    auto buffer = llvm::MemoryBuffer::getFile(p);
    if (!buffer)
      return nullptr;
    return &(texts_[key] = (*buffer)->getBuffer().str());
  }

private:
  std::map<std::string, std::string> texts_;
};

json::Object note(const std::string &code, const std::string &severity, const std::string &message,
                  const std::string &p, unsigned offset) {
  return json::Object{{"code", code}, {"severity", severity}, {"message", message}, {"path", p}, {"offset", offset}};
}

} // namespace

llvm::Expected<json::Value> planIncludesRename(Engine &engine, const json::Object &params,
                                               const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &message) { return llvm::createStringError(message); };
  std::string from = normalized(params.getString("from").value_or(""));
  std::string to = normalized(params.getString("to").value_or(""));
  if (params.getString("from").value_or("").empty() || params.getString("to").value_or("").empty())
    return fail("includes/rename needs from and to");
  std::string fromKey = fileKey(from), toKey = fileKey(to);
  if (fromKey == toKey)
    return fail("the new path is the same as the old one");
  std::vector<Overlay> overlays = parseOverlays(params);
  Texts texts(overlays);

  std::vector<std::string> files{from};
  std::set<std::string> seen{fromKey};
  if (const json::Array *list = params.getArray("files"))
    for (const json::Value &v : *list)
      if (auto f = v.getAsString())
        if (seen.insert(fileKey(*f)).second)
          files.push_back(f->str());
  std::vector<std::string> configs;
  if (const json::Array *list = params.getArray("configs"))
    for (const json::Value &v : *list)
      if (auto c = v.getAsString())
        configs.push_back(c->str());
  if (configs.empty())
    configs = engine.configs();
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  std::vector<Task> tasks;
  if (configs.empty()) {
    fallback = fallbackDatabase(params.getString("driver").value_or(""));
    for (const auto &f : files)
      tasks.push_back({"", fallback.get(), f});
  } else {
    for (const auto &c : configs) {
      std::string error;
      clang::tooling::CompilationDatabase *db = engine.database(c, "", error);
      if (!db)
        return fail("configuration '" + c + "' has no compile database loaded");
      for (const auto &f : files)
        tasks.push_back({c, db, f});
    }
  }

  std::vector<Result> results(tasks.size());
  std::atomic<size_t> next{0};
  unsigned n = std::max(1u, std::thread::hardware_concurrency() / 2);
  n = std::min<unsigned>(n, static_cast<unsigned>(tasks.size()));
  std::vector<std::thread> threads;
  for (unsigned i = 0; i < n; ++i)
    threads.emplace_back([&] {
      for (size_t k; !cancelled && (k = next++) < tasks.size();)
        results[k] = preprocess(tasks[k], overlays);
    });
  for (auto &t : threads)
    t.join();
  if (cancelled)
    return fail("cancelled");

  std::string dirFrom = parentOf(from), dirTo = parentOf(to);
  bool moved = fileKey(dirFrom) != fileKey(dirTo);
  std::string fromName = path::filename(from).str(), toName = path::filename(to).str();

  json::Array edits, notes;
  std::set<std::pair<std::string, unsigned>> done; // (file, offset) of directives seen active
  std::set<std::pair<std::string, unsigned>> noted;
  auto quote = [](const std::string &s, bool angled) { return angled ? "<" + s + ">" : "\"" + s + "\""; };
  auto addEdit = [&](const std::string &p, unsigned offset, unsigned length, const std::string &text,
                     const char *kind, bool selected) {
    edits.push_back(json::Object{{"path", p},
                                 {"offset", offset},
                                 {"length", length},
                                 {"newText", text},
                                 {"kind", kind},
                                 {"selected", selected}});
  };

  for (const auto &r : results)
    for (const auto &d : r.directives) {
      if (!done.insert({d.file, d.offset}).second)
        continue;
      bool includesFrom = d.resolved == fromKey;
      bool ownRelative = d.file == fromKey && moved && !d.resolved.empty() && d.resolved != fromKey &&
                         d.searchDir == fileKey(dirFrom);
      if (!includesFrom && !ownRelative)
        continue;
      if (d.macro) {
        if (noted.insert({d.file, d.offset}).second)
          notes.push_back(note("macro", "blocker",
                               "An #include names the file through a macro; change it by hand.", d.path, d.offset));
        continue;
      }
      const std::string *text = texts.get(d.file, d.path);
      if (!text || d.offset + d.length > text->size())
        continue;
      std::string old = text->substr(d.offset, d.length);
      std::string spelled;
      bool angled = d.angled;
      if (ownRelative) {
        spelled = relativeTo(d.resolvedPath, dirTo);
        angled = false;
      } else {
        std::string includerDir = d.file == fromKey ? dirTo : parentOf(d.path);
        bool relativeToIncluder = d.searchDir == fileKey(parentOf(d.path));
        if (!relativeToIncluder && isUnder(toKey, d.searchDir)) {
          spelled = relativeTo(to, d.searchDirPath);
        } else {
          spelled = relativeTo(to, includerDir);
          if (angled)
            notes.push_back(note("quoted", "warning",
                                 "<" + old.substr(1, old.size() - 2) + "> becomes a quoted include: " + toName +
                                     " is not under an include directory.",
                                 d.path, d.offset));
          angled = false;
        }
      }
      if (spelled.empty()) {
        notes.push_back(note("drive", "blocker", "The new file is on another drive than an including file.", d.path,
                             d.offset));
        continue;
      }
      std::string replacement = quote(spelled, angled);
      if (replacement != old)
        addEdit(d.path, d.offset, d.length, replacement, "code", true);
    }

  // Includes in inactive #if branches, in every file the preprocessor saw.
  std::set<std::pair<std::string, unsigned>> inactiveSeen;
  for (const auto &r : results)
    for (const auto &s : r.skipped) {
      const std::string *text = texts.get(s.file, s.path);
      if (!text || s.end > text->size() || s.begin >= s.end)
        continue;
      llvm::StringRef block = llvm::StringRef(*text).slice(s.begin, s.end);
      size_t lineStart = 0;
      while (lineStart < block.size()) {
        size_t lineEnd = block.find('\n', lineStart);
        if (lineEnd == llvm::StringRef::npos)
          lineEnd = block.size();
        llvm::StringRef line = block.slice(lineStart, lineEnd);
        unsigned lineOffset = s.begin + static_cast<unsigned>(lineStart);
        lineStart = lineEnd + 1;
        llvm::StringRef rest = line.ltrim();
        if (!rest.consume_front("#"))
          continue;
        rest = rest.ltrim();
        if (!rest.consume_front("include"))
          continue;
        rest = rest.ltrim();
        if (rest.empty() || (rest[0] != '"' && rest[0] != '<'))
          continue;
        char close = rest[0] == '"' ? '"' : '>';
        size_t end = rest.find(close, 1);
        if (end == llvm::StringRef::npos)
          continue;
        llvm::StringRef name = rest.slice(1, end);
        unsigned offset = lineOffset + static_cast<unsigned>(rest.data() - line.data());
        unsigned length = static_cast<unsigned>(end + 1);
        if (done.count({s.file, offset}) || !inactiveSeen.insert({s.file, offset}).second)
          continue;
        llvm::StringRef last = path::filename(name, path::Style::posix);
        if (!sameComponent(last.str(), fromName))
          continue;
        std::string includerDir = s.file == fromKey ? dirTo : parentOf(s.path);
        llvm::SmallString<256> joined(parentOf(s.path));
        path::append(joined, name);
        std::string replacement;
        if (close == '"' && fileKey(joined) == fromKey) {
          replacement = relativeTo(to, includerDir);
        } else if (!moved) {
          replacement = name.drop_back(last.size()).str() + toName;
        }
        if (replacement.empty()) {
          notes.push_back(note("inactive", "warning",
                               "An #include of " + fromName + " in an inactive #if branch is not changed.", s.path,
                               offset));
          continue;
        }
        addEdit(s.path, offset, length, quote(replacement, close == '>'), "inactive", false);
        notes.push_back(note("inactive", "warning",
                             "An #include of " + fromName +
                                 " in an inactive #if branch may refer to it: it is offered unchecked.",
                             s.path, offset));
      }
    }

  json::Array parses;
  for (const auto &r : results) {
    parses.push_back(json::Object{
        {"config", r.config}, {"file", r.file}, {"ok", r.ok}, {"errors", static_cast<int64_t>(r.errors.size())}});
  }
  return json::Object{{"edits", std::move(edits)}, {"notes", std::move(notes)}, {"parses", std::move(parses)}};
}

} // namespace opcode
