# Architecture Decision Records

One short record per major decision. Format: Context → Decision → Consequences.
Superseded records stay in place with a pointer to the replacement.

| #                                              | Title                                                                    | Status   |
| ---------------------------------------------- | ------------------------------------------------------------------------ | -------- |
| [001](001-technology-stack.md)                 | Technology stack                                                         | Accepted |
| [002](002-debugging-via-gdb-dap.md)            | Debugging via GDB's native DAP + gap-filling layer                       | Accepted |
| [003](003-plugin-isolation.md)                 | Plugin isolation and loading                                             | Accepted |
| [004](004-claude-integration.md)               | Claude Code integration mechanism                                        | Accepted |
| [005](005-opcode-database.md)                  | Opcode database sources and licensing                                    | Accepted |
| [006](006-search-in-process.md)                | Workspace search in-process with ripgrep's crates                        | Accepted |
| [007](007-editor-and-language-architecture.md) | Editor and language-feature architecture                                 | Accepted |
| [008](008-input-latency-budget.md)             | Measuring the keystroke → paint budget                                   | Accepted |
| [009](009-toolchains.md)                       | Toolchains: declarative plugin contributions, executed by the core       | Accepted |
| [010](010-nasm-debug-info.md)                  | NASM source-level debug info on Win64                                    | Accepted |
| [011](011-build-system.md)                     | Build & run: CMake presets without lock-in, executed by the core         | Accepted |
| [012](012-packages.md)                         | Packages: MSYS2 first, vcpkg on demand, a pinned asm registry            | Accepted |
| [013](013-plugin-api-v1.md)                    | Plugin API v1, the Plugin Manager, and AI-built plugins                  | Accepted |
| [014](014-installer-and-updates.md)            | Installer and auto-update                                                | Accepted |
| [015](015-refactoring-engine.md)               | Refactoring engine: layers, the opcode-refactord sidecar, supervision    | Accepted |
| [016](016-llvm-pin.md)                         | LLVM version pin and shipping opcode-refactord                           | Accepted |
| [017](017-refactoring-edit-model.md)           | Refactoring edit model: plans, preview, atomic apply, undo               | Accepted |
| [018](018-refactoring-verification.md)         | Refactoring verification policy                                          | Accepted |
| [019](019-rename-engine.md)                    | Rename: clangd finds, the engine renames and checks                      | Accepted |
| [020](020-refactoring-corpus.md)               | The refactoring corpus: pinned projects, random renames, build and tests | Accepted |
| [021](021-delete-and-extract.md)               | Safe delete, extract and inline: the engine's own                        | Accepted |
| [022](022-move.md)                             | Move: definitions, symbols, namespaces and matching files                | Accepted |
| [023](023-change-signature.md)                 | Change signature and introduce parameter object                          | Accepted |
| [024](024-class-refactorings.md)               | Class refactorings: static, const, member and free, fields, hierarchy    | Accepted |
| [025](025-constants-and-c-refactorings.md)     | Named constants and the C refactorings: macros, const, linkage, opaque   | Accepted |
| [026](026-localization.md)                     | German interface: English texts as keys, checked by a test               | Accepted |
