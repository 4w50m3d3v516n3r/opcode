# ADR-019: Rename — clangd finds, the engine renames and checks

Status: Accepted (R1)

## Context

Spec §2.2 asks for a full-scope rename: overloads (on request), overrides
across the hierarchy, template specializations, constructors and destructors
on a class rename, macros that name the symbol (flagged), comments and
strings (opt-in, shown separately), and file rename with `#include` fixup.
Spec §4 adds checks that must hold before apply: macro uses are listed and
never edited silently, every build configuration is checked so code in
inactive `#ifdef` branches is not missed, unresolved dependent names need
review, name clashes and shadowing block the apply.

clangd 22's rename (R0) is index-based and fast, but it knows one
configuration, does not report macro bodies or inactive branches, does not
check that the new name resolves to the same declarations, and depends on a
complete background index. Spec §1.1 makes clangd the **Finder** and the
sidecar the **Transformer**.

## Decision

1. **Finder.** The UI asks clangd for `textDocument/references` (with the
   declaration). The files it lists are the candidates, plus every project
   file that contains the old name as a whole word (a text search in the
   core, skipping guarded directories). This catches files clangd has not
   indexed yet and files that only another configuration compiles. When
   more than 300 files mention the name, only clangd's files are parsed and
   the plan says so (`partialSearch` warning).
2. **Transformer: `rename/plan` in `opcode-refactord`.** For every candidate
   file and every configuration, the engine parses the translation unit:
   a source file with its own compile command, a header through the
   inferred command, as clangd does. It runs Clang's indexer
   (`clang::index::createIndexingAction`) and records every occurrence of
   every declaration _named like the old name_: position, USR, role, how it
   is spelled (file, macro argument, macro body, built by token pasting), and
   relations between those USRs: override, constructor or destructor of a
   class, specialization of a template. Done in one pass, so overrides that
   only another translation unit sees are found without a second parse.
3. **The symbol** is the connected component of the target USR over those
   relations. Overloads (functions with the same name in the same scope) join
   only when the user asks.
4. **Edits and flags:**
   - occurrences spelled in the file, or in a macro argument spelled in the
     file, are edited;
   - occurrences inside a macro definition are offered **unchecked**, with a
     `macro` warning that names the macro and every place it is used;
   - names built by token pasting cannot be edited: `macro` blocker on that
     occurrence, the rest of the plan stays usable;
   - a macro argument the macro (or a macro it passes it to) turns into a
     string with `#` or `#@` is edited, with a `macroStringified` warning:
     the program's text changes with the name (`SHOW(value)` printing
     `value = 21`). Found with a preprocessor callback on every expansion;
     macros of system headers (`assert`) are left out, since they stringify
     only for a diagnostic;
   - whole-word text occurrences in code that no configuration compiles
     (inactive `#if` branches in every configuration) are offered unchecked
     with an `inactive` warning;
   - occurrences in comments and string literals are added only when the user
     turns them on, as a separate step;
   - uses through dependent names in templates that the indexer cannot
     resolve to a declaration are listed with a `template` warning
     (NeedsReview).
5. **Clash check.** The engine parses the affected translation units again
   with the planned text (overlays) in every configuration. Every edited
   occurrence must still refer to the renamed symbol, and every pre-existing
   use of the new name must still refer to what it referred to before
   (positions are mapped through the edits). A difference is a `clash`
   blocker naming both declarations. New errors are found by the R0 parse
   check, which runs on the same parse.
6. **The new name** must be an identifier that is not a keyword of the
   file's language and standard. Renaming a symbol declared in a guarded
   file (toolchain, vendor, outside the folder) is refused before any
   parsing.
7. **File rename** (`includes/rename`): the engine reports every `#include`
   that resolves to the file, in every configuration, with the range of the
   spelled name. The core computes the new spelling, keeping quotes or angle
   brackets and the include's relative form.
8. **Fallback.** Without the engine, rename uses clangd's edits as in R0, and
   the plan is NeedsReview with a `notChecked` warning.

## Consequences

- A rename parses every candidate translation unit once per configuration,
  then again for the clash check. The engine parses up to `CPU cores / 2`
  in parallel, reports progress, and can be cancelled. Preamble caching is
  measured against the §6 budget and added if it is needed.
- The engine, not clangd's index, decides what is renamed, so a stale index
  costs time, not correctness.
- Every behaviour above has a golden or negative test.
