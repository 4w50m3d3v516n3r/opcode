# ADR-018: Refactoring verification policy

Status: Accepted (R0); the build/test/rollback steps are implemented in R1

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
</content>
</invoke>
