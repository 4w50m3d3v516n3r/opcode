# Opcode

> **Deutsch:** [README](README.de.md)

A native-feeling Windows IDE for C, C++ and x86/x86-64 assembly (NASM and
GAS), built on the GNU/MinGW-w64 toolchain. Spec: [`SPEC.md`](SPEC.md).

![Opcode debugging a C++ program that calls NASM: stepping by instruction in sum.asm, with the call stack and the registers that changed](docs/images/debug-registers.png)

**Status: Milestones M0–M7 complete.** User guide: [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) (Deutsch: [`docs/USER_GUIDE.de.md`](docs/USER_GUIDE.de.md)). See [CHANGELOG.md](CHANGELOG.md).

**Debugging** (F5) uses GDB in DAP mode: breakpoints in C, C++, NASM and GAS
sources, stepping by line or by instruction, registers (with SIMD lanes and
what changed), memory, the raw stack, disassembly, and a GDB console.

**Claude** (Tools > Claude) connects to your own Claude Code: ask about a
selection, a compiler error or a crash, or click **New Plugin with Claude**
and describe a plugin — Claude Code builds it, loads it into Opcode through
Opcode's MCP server and fixes it until it runs; you keep, revise or discard
it. **Plugins** manages installed plugins (`.opx` files, URLs, git), their
permissions and statistics. Write your own with
[`docs/PLUGIN_GUIDE.md`](docs/PLUGIN_GUIDE.md).

**Packages** (View > Packages) searches MSYS2 and vcpkg together and adds a
library to the project: it installs the package and shows the
`CMakeLists.txt` change as a diff before writing it. New Project offers
"essentials" (Boost, ASIO, fmt, nlohmann/json, Catch2, …). The Assembly tab
installs macro packages from Opcode's registry (`opcode-nasm-win64`,
`opcode-gas-win64`, NASMX) and wires their include folders into CMake.

**New Project** (Ctrl+Shift+N) creates CMake projects from 21 templates (C,
C++, NASM and GAS; x64 and x86). Build with Ctrl+Shift+B, run with Ctrl+F5;
View Assembly Output shows GCC's Intel or AT&T output next to the source.

On first start, **Toolchain Setup** finds or installs MSYS2 with GCC, GDB,
NASM, CMake, Ninja and clangd, then validates them by building, running and
debugging small programs. The installers also run by hand:
`powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Install-Toolchains.ps1 -Components msys2,gcc,cmake,nasm,clangd`.

## Docs

- [Architecture](docs/ARCHITECTURE.md)
- [Architecture decisions](docs/adr/README.md)
- [Open questions & risks](docs/OPEN_QUESTIONS.md)

## Develop

Requirements: Windows 11, Node 22+, Rust stable, and the Visual Studio Build
Tools (C++ workload, for the MSVC Rust target; see ADR-001 §4).

```powershell
npm install
npm run dev              # app with hot reload (Vite + cargo)
```

| Task                | Command                                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Lint (Biome + tsc)  | `npm run lint`                                                                                                     |
| UI unit tests       | `npm test`                                                                                                         |
| Rust tests          | `npm run test:rust`                                                                                                |
| Release binary      | `npm run build:nobundle` → `target/release/opcode.exe`                                                             |
| Installer (NSIS)    | `npm run build`                                                                                                    |
| E2E                 | `cargo install tauri-driver` once, then `npm run test:e2e` (downloads the matching msedgedriver)                   |
| Startup benchmark   | `npm run bench:startup` (budget 800 ms)                                                                            |
| License check       | `npm run check:licenses`                                                                                           |
| Bundle plugins      | `npm run build:plugins` (run by dev/build automatically)                                                           |
| Installer tests     | `powershell -NoProfile -Command "Invoke-Pester scripts\setup"`                                                     |
| Real toolchain      | `cargo test -p opcode-toolchain --test real_toolchain -- --ignored --nocapture`                                    |
| NASM debug info     | `cargo test -p opcode-nasm-dwarf --test gdb -- --ignored --nocapture` (GDB steps through NASM, x64 + x86)          |
| Themes              | `node scripts/build-themes.mjs` (regenerates the palette themes)                                                   |
| Installer + updates | `npm run build` with the updater key (`docs/RELEASING.md`); `node tests/e2e/update-install.mjs`                    |
| Plugin API docs     | `npm run docs:api` (regenerates `docs/api/README.md` from the typings)                                             |
| Claude (real)       | `set OPCODE_E2E_REAL_CLAUDE=1` then `node --test tests/e2e/m6-real.test.mjs` (uses your Claude Code)               |
| Asm registry        | `cargo test -p opcode-pkg --test registry -- --ignored --nocapture` (every entry installs, assembles, links, runs) |
| Template acceptance | `cargo test -p opcode-build --test templates -- --ignored --nocapture` (every template, arch and variant)          |
| Guide screenshots   | `node tests/e2e/screenshots.mjs [name ...]` (retakes `docs/images/`)                                               |
| Opcode database     | `npm run build:opcode-db` (only when the XED pin changes; output is committed)                                     |

`OPCODE_HOME` points the app at a different profile folder (default
`%APPDATA%\Opcode`), which tests use to stay isolated.

## Layout

```
core/opcode-core   Rust: command bus, settings, plugin manifests (no Tauri)
core/opcode-app    Rust: Tauri shell, IPC, opcode-plugin:// scheme
core/opcode-toolchain  Rust: toolchain detection, probes, toolchains.json
core/opcode-build  Rust: project model, CMake, build plans, views, templates
core/opcode-nasm-dwarf  Rust: DWARF line tables for NASM objects (ADR-010)
core/opcode-dap    Rust: GDB DAP sessions and gap-filling requests (ADR-002)
core/opcode-pkg    Rust: MSYS2/vcpkg packages, CMake edits, asm registry (ADR-012)
ui/                SolidJS UI: shell, menus, dock, plugin host, setup wizard
plugin-api/        @opcode/api: typings, manifest schema, worker runtime
plugins/           bundled plugins (languages, asm-docs, toolchains, templates, essentials, themes)
registry/          assembly package registry: index.json, first-party packages, samples
scripts/           installers (Install-*.ps1), benchmark, license check
tests/e2e/         tauri-driver E2E suite
docs/              architecture, ADRs, open questions
```
