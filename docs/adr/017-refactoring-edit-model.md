# ADR-017: Refactoring edit model — plans, preview, atomic apply, undo

Status: Accepted (R0)

## Context

Spec §1.3: every refactoring produces a `RefactorPlan` (steps, a workspace
edit, warnings, blockers, confidence, verification plan). Apply is atomic
across files and one undo step (redoable); if a file changed since the
preview, re-plan instead of applying stale edits. clang-format runs only on
changed ranges and respects `.clang-format`. Edits outside the project root,
to system headers and to vendor dirs are blocked.

Opcode's documents: open files are Monaco models in the UI and may hold
unsaved text; everything else is on disk.

## Decision

1. **Plan type** (Rust, `opcode-refactor::plan`, serialized to the UI):
   `id, kind, title, source (clangd | engine | ai), params, steps,
   files: [{path, base: {hash, origin: buffer|disk}, edits: [TextEdit],
   newText, create|delete|rename}], warnings, blockers, confidence
   (Safe | NeedsReview | Unsafe), verification`. Edits use LSP positions
   (zero-based line, UTF-16 column), converted once on the Rust side. Every
   edit has an id so the preview can uncheck it.
2. **Base text.** The UI sends the current text of every affected file that is
   open in an editor; the others are read from disk. The plan records a hash
   of each base text. Overlapping edits in one file are a blocker.
3. **Guards** (blockers): a path outside the workspace root; a path under the
   toolchain's install root (system headers, e.g. `C:\msys64`); a vendor dir
   (`third_party/`, `external/`, `vendor/` by default; setting
   `refactor.excludedDirs`, and `[paths] excluded` in `.opcode/refactor.toml`);
   a generated file: in a build directory (`build/`, `cmake-build-*`, or
   below a folder holding a `CMakeCache.txt`), or with a generator's marker
   in its first 15 lines (`@generated`, `DO NOT EDIT`, the headers of Bison,
   flex, moc and uic). A blocked plan can be previewed
   but not applied.
4. **Partial apply.** Unchecking edits re-validates the plan. Plans whose edits
   are one unit (every clangd tweak; later: signature changes) become
   `Unsafe` with the warning "applying part of this change may leave code
   that does not compile"; plans of independent edits (diagnostic fix-its,
   batch modernization) stay as they are.
5. **Apply.** The UI sends the plan id, the chosen edits and the current text
   of open affected files. The core:
   - checks every base hash (buffer text for open files, disk otherwise); any
     mismatch fails with "changed since the preview — re-plan";
   - computes the new texts, then runs clang-format on the changed line
     ranges of each file when a `.clang-format`/`_clang-format` exists above
     it (no file → no formatting; clangd already formats its insertions);
   - writes **closed** files atomically: each to a temporary file next to it,
     then renames all; if any step fails, the files already replaced are
     restored and nothing is left half-applied;
   - returns the new text of **open** files; the UI applies it to the models as
     one edit operation each. Open files stay unsaved (as in Visual Studio):
     a refactoring never saves a user's unrelated unsaved changes. The
     verification build (R1) saves the affected files first.
6. **Undo/redo: one step for the whole refactoring.** The core keeps a
   session history (100 entries) of `{plan, files: [{path, before, after,
   open}]}`. Undo first checks that every file still has its `after` text
   (the UI reports open files), then restores all `before` texts the same way
   apply wrote them; redo is the mirror. If any file changed since, undo is
   refused and names the file. In the editor, Ctrl+Z on a model whose last
   change is a refactoring runs the refactoring's undo (all files), so the
   user never undoes one file of a multi-file change by accident.
7. **Create/rename/delete file** edits are part of the same model (needed by
   R1: file rename with include fixup, move to file); R0 supports them in the
   apply/undo code and tests, since clangd's tweaks do not use them.

## Consequences

- The core is the single place that decides whether a plan may be applied,
  for every source (clangd, the sidecar, AI-generated edits later).
- Undo works across editor buffers and closed files without depending on
  Monaco's per-model undo stacks.
- Saving stays the user's decision for open files.
