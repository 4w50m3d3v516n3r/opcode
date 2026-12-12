// The engine's state and requests: compilation databases per configuration
// and parsing translation units over an overlay file system (ADR-015 §5–6).
#pragma once

#include <clang/Basic/Diagnostic.h>
#include <clang/Tooling/CompilationDatabase.h>
#include <clang/Tooling/Tooling.h>
#include <llvm/Support/JSON.h>
#include <llvm/Support/VirtualFileSystem.h>

#include <atomic>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace opcode {

struct Overlay {
  std::string path;
  std::string text;
};

/// Overlays from a request's `overlays: [{path, text}]`.
std::vector<Overlay> parseOverlays(const llvm::json::Object &params);

class Engine {
public:
  /// `compileDatabases/load`: `{databases: [{config, path}]}` → per config,
  /// the number of entries or the error.
  llvm::json::Value loadDatabases(const llvm::json::Object &params);

  /// `document/check`: parse `file` with `overlays` (the editor's unsaved
  /// text) using the database of `config` (or `compileDatabase`), and return
  /// its diagnostics. Nothing on disk is read for overlaid files.
  llvm::Expected<llvm::json::Value> check(const llvm::json::Object &params, const std::atomic<bool> &cancelled);

  /// The database of `config`, loading `path` the first time.
  clang::tooling::CompilationDatabase *database(llvm::StringRef config, llvm::StringRef path, std::string &error);

  /// The configurations loaded so far.
  std::vector<std::string> configs() const;

private:
  std::map<std::string, std::unique_ptr<clang::tooling::CompilationDatabase>> databases_;
};

/// A database for files without one: `driver` (the toolchain's g++, or gcc
/// for .c files) with -std=c++17 or -std=c17, so GCC's headers are found.
std::unique_ptr<clang::tooling::CompilationDatabase> fallbackDatabase(llvm::StringRef driver);

/// A file system of its own (its own working directory, so tools can run in
/// parallel) with `overlays` on top.
llvm::IntrusiveRefCntPtr<llvm::vfs::FileSystem> overlayFileSystem(const std::vector<Overlay> &overlays);

/// The argument adjusters every tool uses: GCC's include paths and target,
/// the engine's builtin headers, syntax only, no output files.
void configureTool(clang::tooling::ClangTool &tool);

/// Collects warnings and errors as `{severity, message, path, line, column}`.
class DiagnosticCollector : public clang::DiagnosticConsumer {
public:
  llvm::json::Array diagnostics;
  void BeginSourceFile(const clang::LangOptions &lo, const clang::Preprocessor *pp) override;
  void HandleDiagnostic(clang::DiagnosticsEngine::Level level, const clang::Diagnostic &info) override;
};

/// The absolute, normalized form of `path` used to compare files
/// (lower-case on Windows).
std::string fileKey(llvm::StringRef path);

} // namespace opcode
