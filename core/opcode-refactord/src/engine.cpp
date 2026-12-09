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

llvm::IntrusiveRefCntPtr<llvm::vfs::FileSystem> overlayFileSystem(const std::vector<Overlay> &overlays) {
  auto memory = llvm::makeIntrusiveRefCnt<llvm::vfs::InMemoryFileSystem>();
  for (const auto &o : overlays) {
    llvm::SmallString<256> path(o.path);
    llvm::sys::path::native(path);
    memory->addFile(path, 0, llvm::MemoryBuffer::getMemBufferCopy(o.text, path));
  }
  auto overlay = llvm::makeIntrusiveRefCnt<llvm::vfs::OverlayFileSystem>(llvm::vfs::getRealFileSystem());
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

class Collector : public clang::DiagnosticConsumer {
public:
  json::Array diagnostics;

  void HandleDiagnostic(clang::DiagnosticsEngine::Level level, const clang::Diagnostic &info) override {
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
};

std::string g_resourceDir;

} // namespace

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
  std::vector<Overlay> overlays;
  if (const json::Array *list = params.getArray("overlays"))
    for (const json::Value &v : *list)
      if (const json::Object *o = v.getAsObject())
        overlays.push_back({o->getString("path").value_or("").str(), o->getString("text").value_or("").str()});

  std::string error;
  clang::tooling::CompilationDatabase *db =
      database(params.getString("config").value_or(""), params.getString("compileDatabase").value_or(""), error);
  std::unique_ptr<clang::tooling::CompilationDatabase> fallback;
  if (!db) {
    // No database: parse as plain C++17 (or C).
    std::vector<std::string> flags{llvm::StringRef(file).ends_with_insensitive(".c") ? "-std=c11" : "-std=c++17"};
    fallback = std::make_unique<clang::tooling::FixedCompilationDatabase>(".", flags);
    db = fallback.get();
  }
  if (cancelled)
    return llvm::make_error<llvm::StringError>("cancelled", llvm::inconvertibleErrorCode());

  clang::tooling::ClangTool tool(*db, {file}, std::make_shared<clang::PCHContainerOperations>(),
                                 overlayFileSystem(overlays));
  tool.appendArgumentsAdjuster(gccAdjuster(g_resourceDir));
  tool.appendArgumentsAdjuster(clang::tooling::getClangSyntaxOnlyAdjuster());
  tool.appendArgumentsAdjuster(clang::tooling::getClangStripOutputAdjuster());
  tool.appendArgumentsAdjuster(clang::tooling::getClangStripDependencyFileAdjuster());
  tool.setPrintErrorMessage(false);
  Collector collector;
  tool.setDiagnosticConsumer(&collector);
  int rc = tool.run(clang::tooling::newFrontendActionFactory<clang::SyntaxOnlyAction>().get());
  return json::Object{{"diagnostics", std::move(collector.diagnostics)}, {"exitCode", rc}};
}

} // namespace opcode
