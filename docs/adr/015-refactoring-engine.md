# ADR-015: Refactoring engine — layers, the `opcode-refactord` sidecar, supervision

Status: Accepted (R0)

## Context

`docs/specs/REFACTORING_SPEC.md` adds C/C++ refactoring with four layers:
Finder and quick actions (clangd), a Transformer (a new C++ sidecar on Clang
LibTooling), an Orchestrator (a new Rust crate) and UI. Existing constraints:
language-server protocol logic lives in the UI (ADR-007), one clangd per
workspace is already running there, every long operation reports through the
UI's task API, the core owns side effects (files, processes).

## Decision

1. **Finder and quick actions stay on the UI's clangd connection.** No second
   clangd. The UI asks clangd for code actions, renames and references;
   clangd 22 returns its tweaks as `clangd.applyTweak` commands and sends the
   edit back through `workspace/applyEdit` (verified with a probe against
   clangd 22.1.4). The UI answers that request with
   `{applied: false, failureReason: "Opcode shows a preview first"}` and
   hands the captured edit to the orchestrator as a plan; nothing is applied
   until the user confirms. Diagnostic fix-its (compiler and clang-tidy) come
   as code actions with inline edits and take the same route.
2. **Orchestrator: new crate `core/opcode-refactor`** (no Tauri): plan model,
   guards, edit application, atomic multi-file writes, formatting of changed
   ranges, undo/redo history, compile-database discovery, and the
   `opcode-refactord` client with supervision. `opcode-app/src/refactor.rs`
   exposes it over IPC. Plans from clangd, from the sidecar and (later) from
   AI-generated edits all go through it (ADR-017).
3. **Transformer: `opcode-refactord`, a C++17 program in `core/opcode-refactord`**
   built with CMake + Ninja by the MSYS2 UCRT64 GCC against MSYS2's
   `clang`/`llvm` packages (they are GCC-built, `libstdc++`, so no second
   compiler is involved; ADR-016 pins the version). It never writes files: it
   returns text edits and diagnostics.
4. **Protocol: JSON-RPC 2.0 over stdio with LSP framing**
   (`Content-Length` headers), so the core reuses `opcode-lsp-host`'s framing
   and process spawning (no console window, toolchain environment). Methods
   at R0: `initialize` (returns the LLVM version it was built with),
   `compileDatabases/load` (per configuration), `document/check` (parse a TU
   with overlays, return diagnostics), `$/cancelRequest`, `shutdown`/`exit`;
   test builds add `debug/sleep`.
5. **Overlay VFS.** Every request carries the text of the open, unsaved
   buffers that matter; the sidecar layers an `llvm::vfs::InMemoryFileSystem`
   over the real file system (`OverlayFileSystem`), so it sees what the user
   sees.
6. **Compile databases per configuration.** The core finds
   `build/<preset>/compile_commands.json` for every configured preset
   (`x64-debug`, `x86-release`, …; CMake already exports them, ADR-011) and the
   single `build/compile_commands.json` of non-preset projects; the sidecar
   loads each with `JSONCompilationDatabase` and answers per configuration,
   so the R1 configuration check (inactive `#ifdef` branches) can ask every
   one.
7. **Supervision, as for language servers:** one sidecar per window, started
   on first use. If it exits, every pending request fails with "the
   refactoring engine stopped" (the plan is re-requested, never half-used),
   and it restarts on the next request with backoff (1 s, 2 s, 4 s); after
   three exits within a minute it stays stopped until the user restarts it
   (`refactor.restartEngine`), with a notification. Requests are cancellable
   (`$/cancelRequest`); the core caps concurrent TU parses (default: CPU
   cores / 2).
8. **Commands and UI entry points.** The spec lists the command palette as one
   entry point; Opcode replaced the palette by Visual Studio-style menus in
   0.2.0. The entry points are the **Edit > Refactor** submenu and
   **Ctrl+Shift+R** (context-sensitive, ranked list), the editor's light bulb
   and context menu, and later the MCP tools. Every one runs a command on the
   Command Bus.

## Consequences

- clangd keeps doing what it is best at, with no duplicate index or memory.
- The sidecar is optional at runtime: without it (not built, or stopped after
  repeated crashes) clangd-based refactorings still work, with the parse check
  skipped and the plan marked `NeedsReview` (ADR-018).
- A second native process to ship and supervise; ADR-016 covers its size.
  </content>
  </invoke>
