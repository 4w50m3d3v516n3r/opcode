# Build Prompt: Opcode Refactor: C/C++ refactoring and design-pattern engine

> Put this file in the Opcode repository as `docs/specs/REFACTORING_SPEC.md` and tell Claude Code:
> *"Read SPEC.md and docs/specs/REFACTORING_SPEC.md completely. Then follow 'How to work' and start with Milestone R0."*

---

## 0. Your role and how to work

You are the lead engineer adding a **professional-grade refactoring system for C and C++** to the existing Opcode IDE. Your standard is CLion, ReSharper C++ and Visual Assist. The difference is that Opcode must also **understand, detect and apply design patterns and C/C++ idioms**.

The guiding rule for the whole engine is: **a refactoring that produces wrong code is worse than no refactoring.** If the engine can't prove an edit is safe (macros, inactive `#ifdef` branches, dependent template names, generated code), it must refuse that part, or flag it and leave it for the user to decide. It must never guess silently.

How to work:

1. **Read first.** Read `SPEC.md`, the existing architecture (Rust core crates, plugin host, LSP host, MCP server, Task/Progress API, UI) and the ADRs. Integrate with what exists. Do not build parallel infrastructure.
2. **Plan, then build.** Before each milestone, write a short plan and an ADR for every non-obvious decision (`docs/adr/NNNN-*.md`). Check the current docs of clangd, Clang LibTooling and clang-tidy before you rely on an API, because they change between LLVM versions.
3. **Milestone gates.** Stop after each milestone (R0–R5). Run the full test suite, show me a short demo script I can follow by hand, and list open risks. Don't start the next milestone without my OK.
4. **Tests are not optional.** Every refactoring and every pattern recipe ships with golden tests (Section 9). If a test is hard to write, the refactoring isn't understood well enough yet.
5. **Never break the build of the IDE itself.** Keep `main` green. Small, reviewable commits.

---

## 1. Architecture

### 1.1 Engine layers

| Layer             | Responsibility                                                                                                      | Technology                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Finder**        | Symbol resolution, find-all-references, call/type hierarchy, workspace symbols                                      | **clangd** (already running) via LSP: `references`, `prepareRename`, `callHierarchy`, `typeHierarchy`, `workspace/symbol`                                  |
| **Quick actions** | Refactorings that clangd already does well                                                                          | clangd **code actions/tweaks** (see 2.1) and **clang-tidy fix-its**                                                                                        |
| **Transformer**   | Everything clangd can't do: signature changes, moves, extract class/interface, pattern application, modernization   | New C++ sidecar **`opcode-refactord`**, built on **Clang LibTooling** (`clang::tooling`, `clang::transformer`, `AtomicChange`, `Rewriter`, `Replacements`) |
| **Orchestrator**  | Plans multi-step refactorings, merges edits from all layers, conflict detection, preview, apply, undo, verification | New Rust crate **`opcode-refactor`** in the core                                                                                                           |
| **UI**            | Menus, lightbulb, preview/diff, wizards, Insights panel                                                             | SolidJS + Monaco (diff editor)                                                                                                                             |

Rationale: clangd already has a background index, so it should do the _finding_. LibTooling is the only robust way to do _semantic rewriting_ of C++, and Rust bindings to libclang (C API) are too limited for rewriting. tree-sitter is **not** used for semantic edits. It may be used only for fast, tolerant syntax features (e.g. outline of a file that doesn't compile), and those must be labelled as syntax-only.

### 1.2 `opcode-refactord` (C++ sidecar)

- Built with the MSYS2 UCRT64 LLVM/Clang development packages (`mingw-w64-ucrt-x86_64-clang`, `…-clang-tools-extra`, `…-llvm`). Pin the LLVM major version in one place. Its runtime DLLs ship with the IDE. Note in an ADR how much this adds to the installer size and why it's worth it. (This is a tool dependency only. GCC stays the only compile toolchain.)
- Protocol: JSON-RPC 2.0 over stdio, spawned and supervised by the Rust core with the same crash-isolation and restart-with-backoff rules as the LSP/DAP hosts.
- Input: `compile_commands.json` from the CMake build directory (CMake already generates it; make sure `CMAKE_EXPORT_COMPILE_COMMANDS=ON`), **per configuration** (Debug/Release, x64/x86).
- **Unsaved editor buffers** are passed in as an overlay VFS (`llvm::vfs::InMemoryFileSystem` over the real FS), so refactorings always see what the user sees.
- Parses only the affected translation units (from the Finder), in parallel and cancellable, using preambles/PCH caching where possible.
- Output is always a **list of text edits plus diagnostics/warnings**. It never writes to disk.

### 1.3 Edit model (shared by everything)

```
RefactorPlan {
  id, kind, title, params,
  steps: [Step],                 // multi-step refactorings stay inspectable
  edits: WorkspaceEdit,          // file → [TextEdit], plus create/rename/delete file
  warnings: [Warning],           // macro usage, inactive #ifdef, templates, ...
  blocked: [Blocker],            // reasons it cannot be applied safely
  confidence: Safe | NeedsReview | Unsafe,
  verification: VerificationPlan
}
```

- Apply is **atomic** across files and is **one undo step** in the IDE (and redoable). If any file changed on disk since the preview, re-plan instead of applying stale edits.
- Formatting: run **clang-format only on the changed ranges**, respecting the project's `.clang-format`. Never reformat untouched code.
- Edits to files outside the project root, to system headers or to configured vendor dirs (`third_party/`, `external/`, `vendor/` by default, editable in settings) are **blocked**.

---

## 2. Refactoring catalogue

Every refactoring is available from: the **Refactor menu** (`Ctrl+Shift+R`, context-sensitive list), the **lightbulb**, the editor context menu, the command palette, and the MCP tools (Section 7). Every one goes through **preview → apply → verify**.

### 2.1 From clangd (wrap with preview and undo, don't reimplement)

Rename symbol, extract variable, extract function, define outline / define inline, expand `auto`, expand macro, populate switch, add `using`, remove `using namespace`, declare special members, generate memberwise constructor, swap if-branches, raw string literal, plus every clang-tidy fix-it the project's `.clang-tidy` enables. Detect at runtime which tweaks the installed clangd offers and show only those.

### 2.2 Core refactorings (own engine)

**Rename & structure**

- **Rename** with full scope: overloads, overrides across the hierarchy, template specializations, constructors/destructors on class rename, macros that _name_ the symbol (flag them), comments and strings (opt-in, shown separately), **file rename with `#include` fixup** everywhere.
- **Safe delete** (refuses if there are uses and lists them).
- **Move** function / class / free function to another file or namespace, with header/source split, include fixup and forward declarations where possible.
- **Move to header / move to source**, **create matching header/source** for a file.
- **Inline function / inline variable / inline typedef**.

**Signatures & classes**

- **Change signature**: add/remove/reorder/rename parameters, change types, default values, `const`/`noexcept`/`[[nodiscard]]`. Updates all call sites, declarations, definitions and **all overrides in the hierarchy**. New parameters get a value at call sites, chosen by the user (default, literal, or "leave a `/*TODO*/` marker and flag").
- **Introduce parameter object** (struct from a parameter list).
- **Extract class**, **extract interface** (pure abstract base from selected members), **extract superclass**.
- **Pull members up / push members down**, with access and virtual-ness preserved.
- **Encapsulate field** (getter/setter, const-correct, update all accesses).
- **Convert member ↔ free function**, **make static**, **make const** (only if proven).
- **Replace magic number/string with named constant** (`constexpr`, `static const` or `#define` depending on C/C++ and the user's choice).

**C-specific**

- Function-like macro → `static inline` function (only when the macro is expression-safe; explain if not).
- Object-like macros → `enum` / `static const` / `constexpr` (C23).
- Add `const` to pointer parameters that are never written through.
- Extract to `static` function, file-scope → `static` linkage when unused externally.
- Struct + functions → opaque-handle ADT (see 3.3).

### 2.3 Modernization suite (C++)

Each item can run on a selection, file, folder or the whole project, with a **dry-run report** before applying:
`NULL`/`0` → `nullptr`, `typedef` → `using`, C-style casts → named casts, `enum` → `enum class` (with call-site fixes), index loops → range-for, raw arrays → `std::array`, `new`/`delete` ownership → `std::unique_ptr`/`std::shared_ptr` (**conservative**: only where ownership is provable, otherwise a report), out-parameters → return value / struct / `std::optional` / `std::expected`, `printf`-family → `std::format`/`std::print` (when the standard level allows), `override`/`final`/`= default`/`= delete`, `[[nodiscard]]` suggestions, rule-of-0/3/5 check and fix.

Every modernization respects the **language standard of each TU**, read from its compile flags (`-std=c11/c17/c2x`, `-std=c++11 … c++23`). Never offer a fix that needs a newer standard than the file is compiled with.

---

## 3. Design patterns & idioms

### 3.1 Three capabilities

1. **Apply** a pattern to existing code through a **wizard**: pick pattern → pick variant → **map roles** to existing code (e.g. _Context = `OrderProcessor`_, _Strategy candidates = these three branches of the `switch` in `process()`_) or create new types → preview (generated code + a small class diagram) → apply. The wizard does more than paste a skeleton: it **moves the user's existing logic** into the new structure and rewires the call sites.
2. **Detect** patterns and anti-patterns in existing code and show them in the **Insights panel** (Section 5), each with a one-click suggested refactoring.
3. **Explain**: every pattern has a built-in doc page (intent, roles, when not to use it, C/C++ trade-offs, cost: allocations, virtual calls, compile-time impact), shown in the wizard and on hover in Insights.

### 3.2 C++ patterns, each with variants

| Pattern                                                         | Variants the wizard must offer                                                                                        |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Strategy                                                        | virtual interface · template policy · `std::function` · `std::variant` + `std::visit`                                 |
| State                                                           | virtual state classes · `std::variant` state machine · table-driven                                                   |
| Observer                                                        | interface + RAII connection handle · `std::function` signal/slot with `weak_ptr` lifetime safety                      |
| Command                                                         | interface with undo/redo stack · `std::function`-based                                                                |
| Visitor                                                         | classic double dispatch · `std::variant` + overloaded lambdas                                                         |
| Factory Method / Abstract Factory                               | virtual · registry (string/enum → creator) · template                                                                 |
| Builder                                                         | fluent builder · designated-initializer struct (C++20)                                                                |
| Prototype                                                       | `clone()` with covariant `unique_ptr`                                                                                 |
| Singleton                                                       | Meyers singleton (thread-safe static) **with an explicit warning** and the suggestion of dependency injection instead |
| Adapter, Facade, Proxy, Decorator, Composite, Bridge            | classic, plus template/static variants where meaningful                                                               |
| Template Method                                                 | classic · **NVI**                                                                                                     |
| Chain of Responsibility, Mediator, Memento, Iterator, Flyweight | classic. For Iterator: make a class work with range-for (`begin`/`end`, iterator traits / C++20 concepts)             |

**C++ idioms (first-class, same wizard):** RAII wrapper for C handles (`HANDLE`, `FILE*`, `SOCKET`, custom `create/destroy` pairs, using `unique_ptr` with a custom deleter or a dedicated class), **PIMPL**, **CRTP**, type erasure, policy-based design, rule of zero, copy-and-swap, scope guard, strong typedef, passkey, `enable_shared_from_this`.

### 3.3 C patterns

Opaque handle / ADT (`typedef struct Foo Foo;` + `foo_create`/`foo_destroy`), **vtable of function pointers** (polymorphism in C), callback + `void* user_data`, init/cleanup pairs with single-exit `goto cleanup` error handling, X-macros (generate from an enum list), intrusive lists with `container_of`, table-driven state machine, ring buffer / fixed-size pool for embedded use.

### 3.4 Recipe format (patterns are data + code, and extensible)

Each pattern lives in `refactor/patterns/<id>/`:

```
recipe.toml        # id, name, category, languages (c/cpp), min standard, variants,
                   # roles (name, kind: class|function|field|branch-set, cardinality),
                   # preconditions, warnings, doc page path
transform.*        # the transformation, implemented in opcode-refactord (C++),
                   # driven by the role mapping
templates/         # code templates for newly generated types (variables filled from the AST)
tests/             # golden tests (Section 9), at least one per variant
docs.md            # the explain page
```
Add a plugin contribution point **`refactorPatterns`** (and **`refactorings`**) to the plugin API, so plugins, including the ones Claude Code builds through the existing "Build me a plugin" flow, can add recipes. Plugin recipes run through the same preview/verify pipeline and need the `editor` permission.

---

## 4. Safety & verification (non-negotiable)

**Before apply:**

- The affected TUs must parse. If they don't, only syntax-level actions are offered, clearly labelled.
- **Macro check:** if a touched symbol appears inside a macro definition or expansion, list each occurrence. Edits inside macro bodies are never made silently.
- **Configuration check:** check the plan against **every configured build configuration** (each `compile_commands.json`), so code in inactive `#ifdef` branches isn't missed. Occurrences found only in inactive regions are listed as warnings.
- **Templates:** dependent-name uses that can't be resolved are listed with `NeedsReview`.
- **Name clashes and shadowing** after rename/move/extract are detected and block the apply.
- **Git:** if the working tree is dirty, offer "create checkpoint" (stash or WIP commit, user's choice) before large or batch refactorings.

**After apply (verification, configurable per refactoring kind, sensible defaults):**

1. Re-parse the changed TUs → must produce no new errors.
2. Build the affected CMake targets (incremental, via the existing build service).
3. Optionally run `ctest` (on by default for batch mode and pattern application).
4. If step 1 or 2 fails where it passed before: show the failure next to the diff and offer **one-click rollback** (the default for batch mode is automatic rollback).

Refactorings that are cheap and provably local (e.g. extract variable) may skip steps 2–3. The default policy is documented in an ADR.

---

## 5. UI

- **Refactor menu** (`Ctrl+Shift+R`): context-sensitive and ranked (most likely action first), with keyboard-only operation throughout.
- **Inline rename** in the editor, with live highlighting of all occurrences in the current file and a counter for other files. `Shift+Enter` opens the full preview.
- **Preview panel** (dockable): a tree of files → changes with per-change checkboxes, Monaco side-by-side diff, a warnings/blockers section at the top, and a confidence badge. Unchecking a change re-validates the plan (e.g. unchecking one call site of a signature change marks the plan as broken).
- **Pattern wizard**: a multi-step dialog (pattern → variant → role mapping with pickers fed by the AST and by the current selection → preview with diagram → apply).
- **Insights panel** ("Refactoring Insights"), per file / folder / project:
  - Metrics: cyclomatic and cognitive complexity, function length, nesting depth, parameter count, class size, fan-in/fan-out, include depth.
  - Smells: long function, god class, long parameter list, deep nesting, **duplicate code** (token-based clone detection across files), switch-on-type-tag, feature envy, data clumps, primitive obsession, global mutable state, raw owning pointers, unused includes (via clangd's include cleaner).
  - **Pattern detection**, e.g. "switch on `kind` in 4 places → State/Visitor candidate", "3 classes with the same construction logic → Factory candidate", "manual `CloseHandle` on every path → RAII wrapper candidate", "existing Observer detected, lifetime-unsafe (raw pointer subscribers)".
  - Every finding: severity, location, explanation, **suggested refactoring button**. Thresholds configurable in `.opcode/refactor.toml` (checked into the project).
  - Analysis runs in the background through the Task/Progress API, incrementally on save, and is cancellable.
- **Batch runner**: choose modernizations and a scope → dry-run report (counts per rule and file) → apply with verification and auto-rollback.
- **History**: a list of applied refactorings in this session with diff and undo.

---

## 6. Performance budgets

Measure these on a benchmark project of about 1,000 C++ files / 300k LOC (pick a suitable open-source project, document which, and add it to the perf benchmarks):

- Refactor menu opens with ranked actions: **< 150 ms**.
- Rename preview after the clangd index is ready: **< 3 s**. Inline rename in the current file: **< 50 ms per keystroke**.
- Change signature with 200 call sites: preview **< 10 s**, cancellable, with progress.
- Insights for a single file on save: **< 500 ms**. Full project scan runs in the background without blocking typing (editor input latency must not regress).
- The sidecar's memory stays bounded: cap the number of parallel TUs (default = CPU cores / 2) and free ASTs after each plan.

---

## 7. Claude Code integration (extend the existing `opcode-mcp`)

New MCP tools: `refactor_list_available` (for a location), `refactor_preview`, `refactor_apply` (requires user approval in the UI, like every mutating tool), `refactor_undo`, `insights_get`, `pattern_list`, `pattern_suggest`, `pattern_preview`, `pattern_apply`.

Context actions in the editor: **"Ask Claude to refactor this"**. Claude must work as a _planner on top of the engine_: it first tries to express the change as a sequence of engine refactorings (deterministic, verifiable). Only for what the engine can't express may it produce free-form edits, and those go through the **same** preview → apply → verify pipeline, are badged **"AI-generated"**, and default to `NeedsReview`. Claude is also allowed to _author new pattern recipes_ as plugins through the existing plugin flow.

Update the `CLAUDE.md` template that the plugin workspace ships with so that it documents the new contribution points and MCP tools.

---

## 8. Settings

Global settings plus project-level `.opcode/refactor.toml`: vendor/excluded dirs, verification policy per kind, Insights thresholds, preferred variants (e.g. "Strategy → variant by default"), naming conventions (used by generated code: `m_` prefix or trailing `_`, getter style, file naming), the clang-format behaviour, and whether comments/strings are included in rename.

---

## 9. Testing

- **Golden tests** for every refactoring and every pattern variant: `input/` + `params.json` + `expected/`. The test harness checks that **input and expected output both compile with GCC** (at the standard levels the test declares) and, where the test has a `main`, that **behaviour is identical** (same stdout/exit code).
- **Round-trip property tests:** rename A→B→A, move X there and back, and extract followed by inline must give byte-identical source (after formatting of the changed ranges).
- **Real-world corpus:** a pinned set of open-source C and C++ projects (small to large, with heavy macro and template use among them; document the choice in an ADR). The CI job applies randomized safe refactorings (renames, extract function, modernizations), then builds and runs each project's tests. Every failure becomes a new golden test.
- **Negative tests:** for each blocker/warning in Section 4, there's a test that proves the engine refuses or warns instead of producing wrong code.
- **UI E2E** (tauri-driver): rename via inline UI, preview checkbox handling, pattern wizard end to end, undo across multiple files.
- **Perf benchmarks** for the budgets in Section 6, with CI tracking of regressions.

---

## 10. Milestones & acceptance criteria

**R0: Foundation**
ADRs (sidecar, LLVM pin, edit model, verification policy). `opcode-refactor` crate, `opcode-refactord` skeleton with JSON-RPC and supervision, overlay VFS, per-config compile DB loading. Edit model, preview panel, atomic multi-file apply, single-step undo/redo. clangd tweaks and clang-tidy fix-its wrapped with preview.
_Accept:_ every clangd tweak from 2.1 works through preview with undo; the sidecar survives being killed mid-plan; golden-test harness runs in CI.

**R1: Core refactorings I**
Rename (full scope, inline UI, file rename + include fixup), safe delete, extract function/variable (own implementation where clangd is weaker), inline, move to file/namespace, header/source operations, all Section 4 safety checks, verification pipeline with rollback.
_Accept:_ rename over the corpus passes build + tests; all negative tests for macros, `#ifdef` and name clashes pass.

**R2: Core refactorings II**
Change signature (with hierarchy), introduce parameter object, extract class/interface/superclass, pull up/push down, encapsulate field, member ↔ free function, make const/static, magic number → constant, C-specific refactorings.
_Accept:_ change signature on a virtual function with 3 overrides and 50+ call sites passes build + tests; performance budgets met.

**R3: Modernization & batch**
Full modernization suite with standard-level awareness, batch runner, dry-run reports, Git checkpoints.
_Accept:_ batch modernization of one corpus project at C++17 and at C++20 builds and passes its tests; no fix exceeds the TU's standard level.

**R4: Pattern engine I**
Recipe format, wizard with role mapping, `refactorPatterns` contribution point, explain pages. First set: **Strategy (all variants), Observer, Factory Method, Builder, Visitor (both variants), PIMPL, RAII wrapper, C opaque handle, C vtable of function pointers.**
_Accept:_ each recipe applied to realistic existing code (not only empty skeletons) compiles, behaves identically, and comes with golden tests per variant.

**R5: Pattern engine II, Insights & Claude**
Remaining patterns and idioms from 3.2/3.3, Insights panel (metrics, smells, clone detection, pattern detection) with suggested refactorings, MCP tools, "Ask Claude to refactor" flow, updated plugin `CLAUDE.md`.
_Accept:_ Insights on the corpus produces findings with a documented precision check (sample 50 findings, report how many are useful); Claude can complete a multi-step refactoring purely through engine tools, with verification green.

---

## 11. Out of scope for this spec

Refactoring of assembly (NASM/GAS) code, cross-language refactoring between C/C++ and assembly (but rename **must warn** when a renamed `extern "C"` / C symbol is referenced from `.asm`/`.s`/`.S` files in the project), and refactoring inside generated files (detect and block them).
