#include "engine.h"

#include <clang/Basic/Diagnostic.h>
#include <clang/Basic/SourceManager.h>
#include <clang/Frontend/FrontendActions.h>
#include <clang/Tooling/ArgumentsAdjusters.h>
#include <clang/Tooling/JSONCompilationDatabase.h>
#include <clang/Tooling/Tooling.h>
#include <llvm/ADT/SmallString.h>
#include <llvm/Support/FileSystem.h>
#include <llvm/Support/MemoryBuffer.h>
#include <llvm/Support/Path.h>
#include <llvm/Support/Program.h>

#include <mutex>

namespace opcode {

namespace json = llvm::json;

std::vector<Overlay> parseOverlays(const json::Object &params) {
  std::vector<Overlay> overlays;
  if (const json::Array *list = params.getArray("overlays"))
    for (const json::Value &v : *list)
      if (const json::Object *o = v.getAsObject())
        overlays.push_back({o->getString("path").value_or("").str(), o->getString("text").value_or("").str()});
  return overlays;
}

std::string fileKey(llvm::StringRef path) {
  llvm::SmallString<256> p(path);
  llvm::sys::fs::make_absolute(p);
  llvm::sys::path::remove_dots(p, /*remove_dot_dot=*/true);
  llvm::sys::path::native(p);
#ifdef _WIN32
  return llvm::StringRef(p).lower();
#else
  return p.str().str();
#endif
}

llvm::IntrusiveRefCntPtr<llvm::vfs::FileSystem> overlayFileSystem(const std::vector<Overlay> &overlays) {
  auto memory = llvm::makeIntrusiveRefCnt<llvm::vfs::InMemoryFileSystem>();
  for (const auto &o : overlays) {
    llvm::SmallString<256> path(o.path);
    llvm::sys::path::native(path);
    memory->addFile(path, 0, llvm::MemoryBuffer::getMemBufferCopy(o.text, path));
  }
  // Not getRealFileSystem(): ClangTool sets the working directory per
  // command, and the shared one would change the process's for every thread.
  llvm::IntrusiveRefCntPtr<llvm::vfs::FileSystem> disk(llvm::vfs::createPhysicalFileSystem().release());
  auto overlay = llvm::makeIntrusiveRefCnt<llvm::vfs::OverlayFileSystem>(disk);
  overlay->pushOverlay(memory);
  return overlay;
}

namespace {

/// The include directories and target of a GCC driver (`g++ -E -v`), so the
/// engine sees the toolchain's headers the way clangd's --query-driver does.
struct DriverInfo {
  std::string target;
  std::vector<std::string> includes;
};

/// GCC's own headers (`lib/gcc/<target>/<version>/include`): its intrinsics
/// use GCC's builtins, which Clang does not have. Clang brings its own. With
/// GCC's, every file that includes <windows.h> or <immintrin.h> stopped
/// parsing after 20 errors.
bool isGccBuiltinDir(llvm::StringRef dir) {
  llvm::StringRef name = llvm::sys::path::filename(dir);
  if (name != "include" && name != "include-fixed")
    return false;
  for (llvm::StringRef up = llvm::sys::path::parent_path(dir); !up.empty(); up = llvm::sys::path::parent_path(up))
    if (llvm::sys::path::filename(up) == "gcc" &&
        llvm::sys::path::filename(llvm::sys::path::parent_path(up)).starts_with("lib"))
      return true;
  return false;
}

const DriverInfo &queryDriver(const std::string &driver, bool cxx) {
  static std::mutex lock;
  static std::map<std::string, DriverInfo> cache;
  std::lock_guard<std::mutex> guard(lock);
  std::string key = driver + (cxx ? "|c++" : "|c");
  auto found = cache.find(key);
  if (found != cache.end())
    return found->second;
  DriverInfo &info = cache[key];

  llvm::SmallString<128> err;
  if (llvm::sys::fs::createTemporaryFile("opcode-refactord-driver", "txt", err))
    return info;
  llvm::SmallString<128> empty;
  if (llvm::sys::fs::createTemporaryFile("opcode-refactord-empty", cxx ? "cpp" : "c", empty))
    return info;
  std::optional<llvm::StringRef> redirects[] = {std::nullopt, std::nullopt, llvm::StringRef(err)};
  llvm::StringRef args[] = {driver, "-E", "-v", "-x", cxx ? "c++" : "c", empty};
  llvm::sys::ExecuteAndWait(driver, args, std::nullopt, redirects, /*SecondsToWait=*/30);
  if (auto buf = llvm::MemoryBuffer::getFile(err)) {
    llvm::SmallVector<llvm::StringRef> lines;
    (*buf)->getBuffer().split(lines, '\n');
    bool inList = false;
    for (llvm::StringRef line : lines) {
      line = line.rtrim("\r");
      if (line.consume_front("Target: "))
        info.target = line.trim().str();
      else if (line.starts_with("#include <...> search starts here:"))
        inList = true;
      else if (line.starts_with("End of search list."))
        inList = false;
      else if (inList) {
        llvm::SmallString<256> dir(line.trim());
        llvm::sys::path::remove_dots(dir, /*remove_dot_dot=*/true);
        if (!isGccBuiltinDir(dir))
          info.includes.push_back(dir.str().str());
      }
    }
  }
  llvm::sys::fs::remove(err);
  llvm::sys::fs::remove(empty);
  return info;
}

bool isGccDriver(llvm::StringRef path) {
  llvm::StringRef name = llvm::sys::path::stem(path);
  return name.ends_with("gcc") || name.ends_with("g++") || name.ends_with("c++") || name == "cc";
}

/// Commands written for GCC: add GCC's include directories and target and
/// the engine's own builtin headers, as clangd does.
clang::tooling::ArgumentsAdjuster gccAdjuster(std::string resourceDir) {
  return [resourceDir](const clang::tooling::CommandLineArguments &args, llvm::StringRef file) {
    if (args.empty() || !isGccDriver(args[0]))
      return args;
    bool cxx = !file.ends_with_insensitive(".c");
    const DriverInfo &info = queryDriver(args[0], cxx);
    clang::tooling::CommandLineArguments out(args.begin(), args.begin() + 1);
    if (!info.target.empty())
      out.push_back("--target=" + info.target);
    if (!resourceDir.empty())
      out.push_back("-resource-dir=" + resourceDir);
    if (!info.includes.empty())
      out.push_back("-nostdlibinc");
    for (const auto &dir : info.includes) {
      out.push_back("-isystem");
      out.push_back(dir);
    }
    out.insert(out.end(), args.begin() + 1, args.end());
    return out;
  };
}

std::string g_resourceDir;

} // namespace

void DiagnosticCollector::BeginSourceFile(const clang::LangOptions &lo, const clang::Preprocessor *pp) {
  clang::DiagnosticConsumer::BeginSourceFile(lo, pp);
  // After a fatal error (a header that is not found) Clang reports nothing
  // more: an error that a refactoring adds would go unnoticed.
  if (pp)
    pp->getDiagnostics().setFatalsAsError(true);
}

void DiagnosticCollector::HandleDiagnostic(clang::DiagnosticsEngine::Level level, const clang::Diagnostic &info) {
    clang::DiagnosticConsumer::HandleDiagnostic(level, info);
    if (level < clang::DiagnosticsEngine::Warning)
      return;
    llvm::SmallString<256> message;
    info.FormatDiagnostic(message);
    json::Object d{
        {"severity", level >= clang::DiagnosticsEngine::Error ? "error" : "warning"},
        // json::Value keeps a StringRef without copying: own the text.
        {"message", std::string(message.str())},
    };
    if (info.hasSourceManager() && info.getLocation().isValid()) {
      const clang::SourceManager &sm = info.getSourceManager();
      clang::PresumedLoc p = sm.getPresumedLoc(sm.getFileLoc(info.getLocation()));
      if (p.isValid()) {
        d["path"] = std::string(p.getFilename());
        d["line"] = p.getLine();
        d["column"] = p.getColumn();
      }
    }
    diagnostics.push_back(std::move(d));
}

void configureTool(clang::tooling::ClangTool &tool) {
  tool.appendArgumentsAdjuster(gccAdjuster(g_resourceDir));
  tool.appendArgumentsAdjuster(clang::tooling::getClangSyntaxOnlyAdjuster());
  tool.appendArgumentsAdjuster(clang::tooling::getClangStripOutputAdjuster());
  tool.appendArgumentsAdjuster(clang::tooling::getClangStripDependencyFileAdjuster());
  // Clang stops at 20 errors; the rest of the file would be missing.
  tool.appendArgumentsAdjuster(clang::tooling::getInsertArgumentAdjuster(
      "-ferror-limit=0", clang::tooling::ArgumentInsertPosition::BEGIN));
  tool.setPrintErrorMessage(false);
}

namespace {
class FallbackDatabase : public clang::tooling::CompilationDatabase {
public:
  explicit FallbackDatabase(std::string driver) : driver_(std::move(driver)) {}

  std::vector<clang::tooling::CompileCommand> getCompileCommands(llvm::StringRef file) const override {
    bool c = file.ends_with_insensitive(".c");
    std::string driver = driver_.empty() ? std::string(c ? "gcc" : "g++") : driver_;
    if (c && !driver_.empty()) {
      // The C driver next to the C++ one.
      llvm::SmallString<256> gcc(llvm::sys::path::parent_path(driver_));
      std::string name = llvm::sys::path::filename(driver_).str();
      if (size_t at = name.find("g++"); at != std::string::npos)
        name.replace(at, 3, "gcc");
      llvm::sys::path::append(gcc, name);
      driver = gcc.str().str();
    }
    return {clang::tooling::CompileCommand(llvm::sys::path::parent_path(file), file,
                                           {driver, c ? "-std=c17" : "-std=c++17", "-c", file.str()}, "")};
  }

private:
  std::string driver_;
};
} // namespace

std::unique_ptr<clang::tooling::CompilationDatabase> fallbackDatabase(llvm::StringRef driver) {
  return std::make_unique<FallbackDatabase>(driver.str());
}

std::vector<std::string> Engine::configs() const {
  std::vector<std::string> out;
  for (const auto &[name, db] : databases_)
    out.push_back(name);
  return out;
}

void setResourceDir(std::string dir) { g_resourceDir = std::move(dir); }

clang::tooling::CompilationDatabase *Engine::database(llvm::StringRef config, llvm::StringRef path,
                                                      std::string &error) {
  std::string key = config.empty() ? path.str() : config.str();
  auto found = databases_.find(key);
  if (found != databases_.end())
    return found->second.get();
  if (path.empty())
    return nullptr;
  auto db = clang::tooling::JSONCompilationDatabase::loadFromFile(path, error,
                                                                  clang::tooling::JSONCommandLineSyntax::AutoDetect);
  if (!db)
    return nullptr;
  // Headers and new files borrow the command of a similar file.
  auto inferred = clang::tooling::inferMissingCompileCommands(std::move(db));
  auto *raw = inferred.get();
  databases_[key] = std::move(inferred);
  return raw;
}

json::Value Engine::loadDatabases(const json::Object &params) {
  json::Object out;
  if (const json::Array *list = params.getArray("databases")) {
    for (const json::Value &v : *list) {
      const json::Object *o = v.getAsObject();
      if (!o)
        continue;
      std::string config = o->getString("config").value_or("").str();
      std::string path = o->getString("path").value_or("").str();
      databases_.erase(config);
      std::string error;
      auto *db = database(config, path, error);
      out[config] = db ? json::Value(json::Object{{"files", static_cast<int64_t>(db->getAllFiles().size())}})
                       : json::Value(json::Object{{"error", error}});
    }
  }
  return out;
}

llvm::Expected<json::Value> Engine::check(const json::Object &params, const std::atomic<bool> &cancelled) {
  std::string file = params.getString("file").value_or("").str();
  if (file.empty())
    return llvm::createStringError("document/check needs a file");
  std::vector<Overlay> overlays = parseOverlays(params);

  std::string error;
  clang::tooling::CompilationDatabase *db =
      database(params.getString("config").value_or(""), params.getString("compileDatabase").value_or(""), error);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  if (!db) {
    fallback = fallbackDatabase(params.getString("driver").value_or(""));
    db = fallback.get();
  }
  if (cancelled)
    return llvm::make_error<llvm::StringError>("cancelled", llvm::inconvertibleErrorCode());

  clang::tooling::ClangTool tool(*db, {file}, std::make_shared<clang::PCHContainerOperations>(),
                                 overlayFileSystem(overlays));
  configureTool(tool);
  DiagnosticCollector collector;
  tool.setDiagnosticConsumer(&collector);
  int rc = tool.run(clang::tooling::newFrontendActionFactory<clang::SyntaxOnlyAction>().get());
  return json::Object{{"diagnostics", std::move(collector.diagnostics)}, {"exitCode", rc}};
}

} // namespace opcode
