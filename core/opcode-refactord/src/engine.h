// The engine's state and requests: compilation databases per configuration
// and parsing translation units over an overlay file system (ADR-015 §5–6).
#pragma once

#include <clang/Tooling/CompilationDatabase.h>
#include <llvm/Support/JSON.h>
#include <llvm/Support/VirtualFileSystem.h>

#include <atomic>
#include <map>
#include <memory>
#include <string>

namespace opcode {

struct Overlay {
  std::string path;
  std::string text;
};

class Engine {
public:
  /// `compileDatabases/load`: `{databases: [{config, path}]}` → per config,
  /// the number of entries or the error.
  llvm::json::Value loadDatabases(const llvm::json::Object &params);

  /// `document/check`: parse `file` with `overlays` (the editor's unsaved
  /// text) using the database of `config` (or `compileDatabase`), and return
  /// its diagnostics. Nothing on disk is read for overlaid files.
  llvm::Expected<llvm::json::Value> check(const llvm::json::Object &params, const std::atomic<bool> &cancelled);

private:
  clang::tooling::CompilationDatabase *database(llvm::StringRef config, llvm::StringRef path, std::string &error);

  std::map<std::string, std::unique_ptr<clang::tooling::CompilationDatabase>> databases_;
};

/// The real file system with `overlays` on top.
llvm::IntrusiveRefCntPtr<llvm::vfs::FileSystem> overlayFileSystem(const std::vector<Overlay> &overlays);

} // namespace opcode
