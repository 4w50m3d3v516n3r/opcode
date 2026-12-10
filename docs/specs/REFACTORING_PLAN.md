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

## R1: Core refactorings I

Goal (spec §10): the engine's own refactorings, starting with a rename that
is complete across configurations, and the full safety and verification
pipeline of spec §4.

### Deliverables, in build order

1. **Engine rename** (ADR-019): `rename/plan` in `opcode-refactord`: occurrences
   from Clang's indexer in every candidate TU and configuration, the symbol as
   the component over override, constructor/destructor and specialization
   relations, overloads on request, macro arguments edited, macro bodies
   offered unchecked, token-pasted names blocked, inactive branches offered
   unchecked, comments and strings on request, then the clash check on the
   planned text. Parallel TUs (cores / 2), progress, cancellation.
2. **Orchestrator and UI for rename:** clangd references plus a word search
   as the finder; the engine's plan in the preview; clangd's rename as the
   fallback. **Inline rename:** F2 edits the name in place, every occurrence in
   the file follows as you type, a counter shows other files; Enter applies
   when the plan is Safe (otherwise the preview opens), Shift+Enter opens the
   preview, Escape restores.
3. **Verification after apply** (ADR-018): save the changed files, build the
   current configuration through the build service, run `ctest` at the `test`
   level (new build action), compare with the last result before the
   refactoring; a new failure shows next to the diff with **Roll back**
   (automatic in batch mode, R3). Git checkpoint offer (stash or WIP commit)
   before large refactorings when the working tree is dirty.
4. **File rename with `#include` fixup** (`includes/rename`): from the
   Explorer (Rename on a C/C++ file) and from the Refactor menu.
5. **Safe delete** (ADR-021): refuses with the list of uses; deletes declaration and
   definition when there are none.
6. **Extract variable / extract function (engine)** (ADR-021): for selections clangd
   rejects (expressions with side effects in conditions, several outputs via
   reference parameters, `return` inside the selection), with the same checks.
7. **Inline** function, variable and typedef/alias (ADR-021; done for free functions, local variables, typedefs and aliases).
8. **Move** (ADR-022) function or class to another file or namespace; **move to
   header / move to source**; **create matching header/source**, with include
   fixup and forward declarations (done; limits in ADR-022).
9. **Corpus** (ADR-020): pinned open-source C and C++ projects with heavy
   macro and template use; a CI job renames randomly chosen symbols, builds
   and runs each project's tests. Every failure becomes a golden test (done:
   cJSON, zlib, tinyxml2, pugixml and fmt; nightly in `corpus.yml`).

### Tests

- Golden cases for every refactoring above, under
  `tests/refactor/golden/<case>` with `"engine": true`.
- Negative cases for each §4 check: macro body, token pasting, inactive
  branch, name clash, shadowing, template dependent name, guarded files.
- Round trips: rename A→B→A and extract→inline are byte-identical.
- E2E: inline rename, verification failure with rollback, file rename.

### Acceptance (spec)

- Rename over the corpus passes build and tests.
- All negative tests for macros, `#ifdef` and name clashes pass.

## R2: Core refactorings II

Goal (spec §10): the refactorings that change signatures and class
structure, and the constants and C-specific refactorings. (The performance
benchmark, a project of about 1,000 files, was dropped from R2 on
2026-12-10 by decision of the project owner: such a project is not
realistic to pin and build here. Spec §6's budgets stay unmeasured.)

### Deliverables, in build order

1. **Change signature** (ADR-023): `signature/describe` (the function's
   parameters, return type, qualifiers and hierarchy) and `signature/plan`:
   add, remove, reorder and rename parameters, change their types and
   default values, the return type, `const`, `noexcept` and `[[nodiscard]]`.
   Every declaration, definition and override in the hierarchy and every
   call site changes; a new parameter's value at the calls is the user's
   choice (its default, a literal, or a flagged `/* TODO */` marker). Calls
   the engine cannot rewrite (macro bodies, the function's address taken,
   dependent calls in templates) are listed. A dialog edits the signature;
   the preview follows (done: 27 golden cases, E2E in tests/e2e/r2.test.mjs).
2. **Introduce parameter object** (ADR-023): a struct from selected
   parameters, built on change signature (done: 6 golden cases, E2E).
3. **Make static / make const** (ADR-024), only when proven: a member
   function that uses no `this` becomes `static`; one that writes no member
   and calls only const members becomes `const` (make static and make const
   done: on change signature, 4 golden cases, E2E). **Member ↔ free function**
   (done: 9 golden cases, E2E).
4. **Encapsulate field** (ADR-024): a getter and setter, const-correct;
   every access outside the class goes through them (done: 6 golden cases,
   E2E).
5. **Extract class / interface / superclass, pull members up / push members
   down** (ADR-024), keeping access and virtual-ness (done: 13 golden
   cases, E2E for extract interface).
6. **Magic number or string → named constant** (ADR-025): `constexpr`,
   `static const` or `#define`, by language and the user's choice; every
   equal literal in the scope on request (done: 9 golden cases, E2E).
7. **C refactorings** (ADR-025): a function-like macro → `static inline`
   function (only when the macro is expression-safe, else the reason);
   object-like macros → `enum`, `static const` or `constexpr` (C23); `const`
   on pointer parameters never written through; file-scope functions and
   variables not used elsewhere → `static`; struct and its functions →
   opaque handle (done: 14 golden cases, an engine test, 2 E2E tests).
8. **Corpus:** extract function and change signature (a parameter added
   with a default) join the random renames (done: cJSON and tinyxml2, 16
   refactorings, no failures).

### Tests

- Golden cases for every refactoring above; negative cases for every refusal.
- Change signature on a virtual function with three overrides and 50+ call
  sites in several files: builds and behaves the same.
- Round trips: change signature and back (reorder, rename, add then remove)
  is byte-identical.
- E2E: change signature through the dialog; preview with an unchecked call
  site marks the plan partial.

### Acceptance (spec)

- Change signature on a virtual function with 3 overrides and 50+ call
  sites passes build and tests.
- ~~The performance budgets are met.~~ Dropped with the benchmark.

### Risks

- Change signature touches every call site: one missed call breaks the
  build. The parse check of every affected unit in every configuration
  catches it before applying, but files outside the candidates (found by
  the function's name) are not parsed.
- Without a benchmark, a slow path in the engine (a large project, many
  configurations) is found by users, not by CI.
- The class refactorings move code between files: the include and forward
  declaration logic of the moves (ADR-022) is reused and carries its limits.
