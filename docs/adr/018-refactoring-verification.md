# ADR-018: Refactoring verification policy

Status: Accepted (R0: policy and the parse check; R1: build, test, rollback, checkpoints)

## Context

Spec §4: after apply, (1) re-parse the changed TUs with no new errors, (2)
build the affected CMake targets, (3) optionally run `ctest`, (4) on a new
failure show it next to the diff and offer one-click rollback (automatic in
batch mode). Cheap, provably local refactorings may skip 2–3. The default
policy is to be documented here.

## Decision

Verification levels, chosen per refactoring kind and overridable in
`refactor.verification` (settings) and `.opcode/refactor.toml`
`[verification]`:

| Level   | Steps                                                       |
| ------- | ----------------------------------------------------------- |
| `parse` | re-parse the changed TUs (sidecar, overlays): no new errors |
| `build` | `parse` + build the affected CMake targets (incremental)    |
| `test`  | `build` + `ctest` for the affected targets                  |

Defaults:

| Kind                                                                                                                                                                           | Level   | Rollback on failure |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- | ------------------- |
| Local, single-file tweaks: extract variable, raw string, swap if-branches, swap operands, expand `auto`, populate switch, add/remove `using`, expand macro, diagnostic fix-its | `parse` | offered             |
| Rename, extract function, define outline/inline, special members, memberwise constructor, scoped enum                                                                          | `build` | offered             |
| Signature changes, moves, class/interface extraction (R1–R2)                                                                                                                   | `build` | offered             |
| Batch modernization (R3), pattern application (R4–R5)                                                                                                                          | `test`  | automatic           |
| AI-generated free-form edits (R5)                                                                                                                                              | `test`  | offered             |

- "New" errors: diagnostics present after the change and not before
  (compared by file, message and the corresponding line); errors that
  already existed do not fail verification.
- **The parse step runs before apply**, on the planned text as overlays, so a
  tweak that would break the TU is flagged in the preview (confidence
  `NeedsReview`, with the errors) instead of being discovered afterwards. It
  runs again after apply only for files the user edited in between.
- The build and test steps run after apply, through the existing build
  service, with the affected files saved first.
- When the sidecar is not available (not built, or crashed three times),
  `parse` is skipped with a visible warning; the plan's confidence is at most
  `NeedsReview`.

## R0 scope

R0 implements the policy table and the pre-apply `parse` check (it is how
the sidecar's overlay VFS and per-configuration compile databases are used
in R0). Build, test and rollback are R1.

## R1 implementation

- The build service has a `test` action: build, then `ctest --test-dir
  <build> -C <config> --output-on-failure --no-tests=ignore --output-junit`;
  the JUnit report gives the failing tests' names (`Build and Run Tests` in
  the command palette).
- After a refactoring at the `build` or `test` level is applied, the UI runs
  the build service (which saves dirty files first) and compares with the
  last build before the refactoring: errors by file and message (not by
  line, which the refactoring may move), failing tests by name, and a failed
  build without a matched error unless the previous build failed too.
  Only CMake and Makefile projects are verified this way; a quick project
  builds a single file, which says nothing about a multi-file change.
  `refactor.verifyAfterApply: false` turns it off.
- On a new failure the preview opens again on the applied plan, with the
  failures and **Roll back** (undo the refactoring, then save the files the
  build saved) or **Keep**. Roll back refuses when another refactoring was
  applied after it.
- Git checkpoint: before applying a plan that changes at least
  `refactor.checkpointFiles` files (default 5) while the work tree has
  uncommitted changes, the user can save a stash entry (`git stash create`
  plus `git stash store`, which leave the working tree and the index alone;
  untracked files are not included), make a WIP commit, continue, or cancel.
