# Refactoring golden tests

One directory per case (refactoring spec §9):

- `input/`: the project before the refactoring.
- `params.json`: what to run.
- `expected/`: the project after it, byte for byte.

Run them with `cargo test -p opcode-refactor --test golden`. The harness is
`core/opcode-refactor/tests/golden/main.rs`. For each case it:

1. asks clangd for the refactoring, as the IDE does;
2. plans and applies it through `opcode-refactor`, then undoes and redoes it;
3. compiles `input/` and `expected/` with GCC at every standard in `standards`;
4. compares the program's output and exit code when there is a `main`.

| `params.json` key         | Meaning                                                                                                                                     |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `refactoring`             | A clangd tweak id (`ExtractVariable`, `DefineOutline`, …), `rename` or `fixit`                                                              |
| `file`                    | The file the refactoring starts in                                                                                                          |
| `select` / `cursor`       | Select this text, or place the cursor at its start                                                                                          |
| `nth`                     | Which occurrence of that text (1-based, default 1)                                                                                          |
| `newName`                 | `rename`: the new name                                                                                                                      |
| `diagnostic`, `clangTidy` | `fixit`: the diagnostic code, and the clang-tidy checks to enable                                                                           |
| `standards`               | For example `["c++17", "c++20"]`                                                                                                            |
| `clangd`                  | The clangd major version the case was recorded with                                                                                         |
| `clangdArgs`              | Extra clangd arguments                                                                                                                      |
| `knownDefect`             | The recorded clangd produces broken code here. The case passes only while the result still fails step 3 or 4, so a fixed clangd is noticed. |
| `expectBehaviourChange`   | Engine cases: why the result behaves differently on purpose (the plan warns about it). The case fails if both trees behave alike.           |

## Engine cases (`engine-*`)

Cases with `"refactoring": "engine.rename"`, `"engine.renameFile"` or
`"engine.delete"` (safe delete of the symbol at `cursor`) or
`"engine.extractVariable"` / `"engine.extractFunction"` (the `select` text,
occurrence `nth`, named `newName`) or `"engine.inline"` (the local
variable, type alias or function at `cursor`; every use, or with `"all": false` the
use at the cursor; every source and header of the case is a candidate) or the
moves of ADR-022: `"engine.moveToSource"` / `"engine.moveToHeader"` (the
function defined at `cursor` to `newPath`, its counterpart; a move to the source
is moved back and must equal `input/`), `"engine.createMatching"` (`newPath`,
the matching file to create), `"engine.moveToFile"` (the function or class at
`cursor` to the header `newPath`; the sources are the `.cpp` of the same stem)
and `"engine.moveToNamespace"` (to the namespace `newName`) run the engine's own
refactorings (`opcode-refactord`, ADR-019) instead of clangd. The harness writes one
compile database per configuration, asks the engine for the plan, and checks
the plan's warning and blocker codes exactly. A case that applies then
also checks undo and redo, goes back (the result must equal `input/` byte
for byte: a rename renames back, an extract is inlined again, a move to the
source moves back to the header), and builds both trees in every
configuration. Negative cases set
`"apply": false` and only check the notes. Engine cases are skipped when the
engine is not built (`npm run build:refactord -- --testing`), unless
`OPCODE_REFACTORD_REQUIRED=1`.

| `params.json` key                  | Meaning                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------- |
| `configs`                          | `[{"name": "debug", "defines": ["TRACE"]}, …]`; default: one, without defines |
| `overloads`, `comments`, `strings` | The rename options                                                            |
| `selectOptional`                   | Also apply the flagged edits that are unchecked by default                    |
| `expectWarnings`, `expectBlockers` | The plan's note codes, exactly (`macro`, `inactive`, `template`, `clash`, …)  |
| `expectError`                      | The engine refuses with an error containing this text                         |
| `apply`                            | `false`: check the notes only                                                 |
| `roundTrip`                        | `false`: do not rename back (it is skipped anyway when edits are optional)    |
| `newPath`                          | `engine.renameFile`: the new path of `file`; moves: the target; relative      |
| `includeDirs`                      | Include directories (`-I`), relative to the case, for parsing and building    |
| `note`                             | What the case shows                                                           |

To add a case:

1. Write `input/` and `params.json`.
2. Run the tests with `OPCODE_GOLDEN_BLESS=1` (and `OPCODE_GOLDEN_CASE=<name>`, or `<prefix>*`) to write `expected/`.
3. Review `expected/` before committing.
