# Refactoring engine — milestone plans

Spec: [REFACTORING_SPEC.md](REFACTORING_SPEC.md). Decisions: ADR-015 (engine
and sidecar), ADR-016 (LLVM pin), ADR-017 (edit model), ADR-018 (verification).

## R0: Foundation

Goal (spec §10): the plumbing every later milestone needs, proven with the
refactorings clangd already provides.

### Deliverables

1. **`core/opcode-refactor`** (Rust lib, no Tauri)
   - `plan`: `RefactorPlan`, file changes, edits with ids, warnings, blockers,
     confidence, verification level; plans from an LSP `WorkspaceEdit`.
   - `text`: LSP positions (UTF-16) → byte offsets, apply edits, overlap check.
   - `guard`: workspace root, toolchain root, vendor dirs, build dirs.
   - `apply`: base-hash check, atomic writes with restore on failure,
     create/rename/delete, changed-range clang-format.
   - `history`: one-step undo/redo across files.
   - `compiledb`: per-configuration `compile_commands.json` discovery.
   - `engine`: the `opcode-refactord` client — spawn, JSON-RPC, pending
     requests, cancellation, restart with backoff, crash accounting.
2. **`core/opcode-refactord`** (C++17, CMake): JSON-RPC over stdio,
   `initialize`, `compileDatabases/load`, `document/check` with an overlay VFS,
   `$/cancelRequest`, `shutdown`/`exit`, `debug/sleep` (tests).
3. **App glue** `opcode-app/src/refactor.rs`: IPC for plan, revalidate, apply,
   undo, redo, history, engine status/restart.
4. **UI**
   - LSP client: `textDocument/codeAction`, `workspace/executeCommand`, and
     `workspace/applyEdit` captured into a plan instead of applied.
   - Edit > Refactor submenu and Ctrl+Shift+R (ranked actions at the cursor),
     light bulb (Monaco code-action provider), editor context menu, Rename
     (F2) through the preview.
   - Refactoring Preview panel: warnings/blockers, confidence badge, file tree
     with per-edit checkboxes, Monaco side-by-side diff, Apply/Cancel.
   - Undo/Redo Refactoring (Edit menu; Ctrl+Z on a refactored model runs it).
5. **Golden-test harness** `tests/refactor/golden/<case>/{input/, params.json,
   expected/}`: drives clangd, plans and applies through `opcode-refactor`,
   compares with `expected/`, undoes and compares with `input/`, compiles
   input and expected with GCC at the declared standards and compares the
   program's output when it has a `main`. One case per clangd tweak in spec
   §2.1, rename, and a clang-tidy fix-it. Runs in CI (new MSYS2 job).
6. **Settings**: `refactor.excludedDirs`, `refactor.verification`;
   `.opcode/refactor.toml` `[paths] excluded`.

### Acceptance (spec)

- Every clangd tweak of §2.1 works through preview with undo: golden cases
  (plan → apply → undo → redo, byte-exact) plus UI E2E for a single-file
  tweak, a multi-file tweak (define outline) and rename.
- The sidecar survives being killed mid-plan: an E2E/integration test kills it
  during `document/check`; the request fails cleanly, the next one restarts
  it and succeeds.
- The golden-test harness runs in CI.

### Order

ADRs → `opcode-refactor` (unit tests) → golden harness for clangd → app glue
→ UI (LSP code actions, preview, undo) → sidecar → supervision tests → E2E →
docs (ARCHITECTURE, user guide, CHANGELOG).

### Risks

- Sidecar build needs MSYS2's `mingw-w64-ucrt-x86_64-llvm` (headers, CMake
  config; ~430 MB). Not installed on the development machine yet.
- clangd only offers some tweaks in specific code shapes; each golden case
  needs code that triggers it, and the set may change between clangd
  versions (cases name the clangd version they were recorded with).
- `workspace/applyEdit` answered with `applied: false` makes clangd report an
  error for the command; the UI treats that error as the expected outcome.
  </content>
  </invoke>
