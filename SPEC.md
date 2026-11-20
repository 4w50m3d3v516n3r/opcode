# Build Prompt: "Opcode" — a native-feeling C/C++ & Assembly IDE for Windows (GCC-based)

> Working title: **Opcode** (rename freely). Put this file in an empty repository as `SPEC.md` and tell Claude Code:
> _"Read SPEC.md completely. Then follow the 'How to work' section and start with Milestone 0."_

---

## 0. Your role and how to work

You are the lead architect and implementer of a new Windows IDE for C, C++ and x86/x86-64 assembly with two assemblers: **NASM** and **GAS** (the GNU Assembler, in both Intel and AT&T syntax). The IDE is built entirely on the **GNU/MinGW-w64 toolchain**. **Microsoft Visual C++ (MSVC), MASM (`ml.exe`/`ml64.exe`) and MASM-compatible assemblers, `link.exe`, Visual Studio, the Visual Studio Build Tools and the Windows SDK are out of scope: do not detect, install, support or depend on them.** You build the IDE end to end, incrementally, with working software at every milestone.

**Rules of engagement**

1. Before writing code, produce `docs/ARCHITECTURE.md` (module map, process model, data flow, plugin API surface) and one short ADR per major decision in `docs/adr/`. Keep them current as you go.
2. Work milestone by milestone (Section 15). Each milestone ends with: building and running on Windows 11 x64, running its acceptance tests, and a short `CHANGELOG.md` entry. Don't start the next milestone while the current one has failing acceptance tests.
3. Prefer boring, proven building blocks (LSP, DAP, CMake, Ninja, MSYS2/pacman) over inventing protocols. Invent only where nothing exists.
4. **Everything is a plugin.** Built-in features (C/C++ support, NASM, GAS, themes, templates, the Claude integration) are implemented as bundled plugins on the same public API third-party plugins use. If a built-in needs a private API, the public API is incomplete: fix the API.
5. Simplicity check on every abstraction: if an interface has one implementation and no realistic second one, don't create the interface.
6. Never ship code that depends on a license we can't comply with (see Section 14).
7. When a requirement here is technically impossible or unwise, say so in an ADR, propose the closest sound alternative and continue. Don't silently skip it.

---

## 1. Product vision (non-negotiable qualities)

- **Lightning fast:** feels like a native editor, not a web page.
- **Breathtaking:** a distinctive visual identity, not a VS Code clone. Calm, dense, beautiful typography, subtle motion, crisp at every DPI.
- **Works out of the box:** first start → toolchains installed or detected and _verified_ → user compiles, runs and debugs "Hello World" in C, C++, NASM and GAS within minutes, with no manual configuration.
- **Deep low-level debugging:** source-level C/C++ and source- plus instruction-level assembly debugging are equally important.
- **Extensible without complexity:** a small, well-documented plugin API that Claude Code itself can write plugins against, and that the IDE can hot-load.

### Performance budgets (enforce with automated benchmarks in CI)

| Metric                                             | Budget                                |
| -------------------------------------------------- | ------------------------------------- |
| Cold start to interactive editor                   | < 800 ms (excluding first-run setup)  |
| Keystroke → paint latency                          | < 16 ms p99                           |
| Open 100k-line file                                | < 300 ms, smooth scrolling at 60+ fps |
| Idle RAM (one small project open)                  | < 300 MB total across processes       |
| Incremental build trigger → compiler process start | < 50 ms                               |
| Plugin hot-reload                                  | < 500 ms                              |

---

## 2. Technology stack (decided; document it in ADR-001)

| Layer                 | Choice                                                                                                                                                               | Why                                                                                                                 |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| App shell / core      | **Tauri 2 + Rust**                                                                                                                                                   | Small binary, fast startup, WebView2 is preinstalled on Windows 11, Rust core for process/file/IPC work             |
| UI framework          | **SolidJS + TypeScript** (Vite)                                                                                                                                      | Fine-grained reactivity, no virtual-DOM overhead, tiny runtime                                                      |
| Editor component      | **Monaco Editor** (core only; no VS Code workbench)                                                                                                                  | Mature multi-cursor, folding, minimap, hover, completion and inline-hint UI                                         |
| Language intelligence | **LSP**: `clangd` for C/C++ (configured for the MinGW-w64 GCC target), `asm-lsp` for NASM and GAS, plus our own opcode-documentation provider                        | Standard protocol and best-in-class servers                                                                         |
| Debugging             | **DAP** via **GDB's native DAP mode** (`gdb -i dap`, GDB ≥ 14)                                                                                                       | One debugger and one debug-info format (DWARF) for everything, including full source-line debugging of NASM and GAS |
| Build model           | **CMake + Ninja** for all project types, including pure-assembly projects (`enable_language(ASM_NASM)` for NASM, `enable_language(ASM)` for GAS)                     | One model for every project type, with no custom CMake language modules needed                                      |
| Packages              | **MSYS2 pacman** (prebuilt binaries, primary), **vcpkg** with MinGW triplets (fallback for libraries MSYS2 lacks), plus our own **asm-package registry** (Section 8) | Prebuilt packages install in seconds; vcpkg covers the long tail                                                    |
| Settings              | JSON with JSON Schema (validation and completion in the settings editor)                                                                                             | Simple, diffable and documented                                                                                     |
| Plugin runtime        | JS/TS plugins in isolated **Web Workers** (logic) + sandboxed iframes (custom UI); optional **sidecar processes** speaking JSON-RPC for native plugins               | Crash isolation, hot reload, and any language for heavy plugins                                                     |

If, while you build Milestone 1, profiling shows Monaco cannot meet the latency budget, write an ADR evaluating CodeMirror 6 before you switch.

---

## 3. Process model and architecture

```
┌──────────────────────────── Opcode.exe (Tauri, Rust core) ────────────────────────────┐
│ Core services (Rust):                                                                 │
│  Workspace & VFS (notify watcher) · Process Manager (Job Objects, ConPTY)             │
│  Toolchain Service · Build Orchestrator · Package Service · Settings · Secrets (DPAPI)│
│  LSP Host · DAP Host · Plugin Host Manager · Command Bus · IDE MCP Server             │
├───────────────────────────────────────────────────────────────────────────────────────┤
│ UI (WebView2, SolidJS): layout/docking · Monaco · panels · command palette · theming  │
└───────────────────────────────────────────────────────────────────────────────────────┘
      │ JSON-RPC (stdio / named pipes)
      ├── clangd · asm-lsp                          (language servers)
      ├── gdb -i dap                                (debug adapter)
      ├── plugin workers / sidecars                 (extensions)
      └── claude (Claude Code via Agent SDK / CLI)  (AI integration, Section 10)
```

**Principles**

- **Command Bus:** every user action is a named command (`build.run`, `debug.stepInstruction`, …) with typed args. Menus, keybindings, the palette, plugins and Claude all go through it. Commands are discoverable and documented automatically.
- **Contribution points:** plugins declare static contributions in `plugin.json` (commands, menus, keybindings, panels, languages, grammars, themes, toolchains, project templates, debug adapters, package sources, settings, snippets). The core reads manifests at startup _without_ executing plugin code (lazy activation via `activationEvents`), which keeps startup fast.
- **Services are owned by the Rust core.** UI and plugins are clients. No business logic lives in UI components.
- **Every long operation** (install, build, index, download) reports through one unified Progress/Task API, which feeds a task center in the UI and supports cancellation.
- **Crash isolation:** a crashing plugin, LSP or debug adapter never takes down the IDE. It restarts with backoff and the user gets a non-blocking notification.

Suggested repo layout:

```
/core            Rust crates: opcode-core, opcode-toolchain, opcode-build, opcode-pkg,
                 opcode-lsp-host, opcode-dap-host, opcode-plugin-host, opcode-mcp
/ui              SolidJS app
/plugin-api      @opcode/api — TypeScript typings + runtime shim (published, versioned)
/plugins         Bundled plugins: lang-c-cpp, lang-nasm, lang-gas, toolchain-gcc,
                 toolchain-nasm, templates-windows, themes-core, claude-integration, asm-docs
/scripts         PowerShell bootstrap/installers (Section 5)
/registry        Seed index for the asm-package registry (Section 8)
/cmake           CMake helper modules shipped with the IDE
/docs            Architecture, ADRs, plugin developer guide, user guide
/tests           Unit, integration, E2E (WebDriver via tauri-driver), perf benchmarks
```

---

## 4. Toolchains (must work out of the box)

Supported toolchains, x64 by default, with x86 (32-bit) as an option:

- **GCC (MinGW-w64)** via **MSYS2 UCRT64** (`gcc`, `g++`, `ld`, `windres`, `objdump`, `gdb`). For 32-bit targets, use the MSYS2 **MINGW32** environment (optional, installed on demand). WinLibs standalone builds are an alternative source the user can point to.
- **GAS (GNU Assembler, `as`)**, part of GNU binutils and therefore of every GCC toolchain, so no extra install is needed.
  - `.S` files are run through the C preprocessor (`gcc -c file.S`), which allows `#include`, `#define` and shared constants with C code. `.s` files are assembled as-is.
  - Both syntaxes are first-class: **Intel syntax** (`.intel_syntax noprefix`, the default in new templates) and **AT&T syntax** (GCC's native output format).
  - Win64 unwind information via `.seh_proc`, `.seh_pushreg`, `.seh_stackalloc`, `.seh_endprologue`, `.seh_endproc`, so assembly functions have correct stack traces and work with C++ exceptions and SEH.
- **NASM** (`-f win64` / `-f win32`), linked with GCC/`ld`.
- **clangd** from MSYS2 (`mingw-w64-ucrt-x86_64-clang-tools-extra`), used only for C/C++ intelligence. Do **not** add a clang compile toolchain in v1.

Windows headers and import libraries come from **mingw-w64** (`windows.h`, `libkernel32.a`, `libuser32.a`, …). Resources are compiled with `windres`. No Windows SDK is required.

Make assemblers pluggable through the toolchain API, so further assemblers (e.g. FASM, YASM, or 6502 assemblers like ca65/ACME) can be added as plugins later.

### Toolchain abstraction

A toolchain plugin implements: `detect()`, `validate()`, `environment()` (PATH and env vars for the MSYS2 environment, cached), `cmakeToolchainFile()`, `debugAdapterFor(target)`, `problemMatchers()` (to parse compiler/assembler output into Problems) and `defaultFlags(config)`.

### Debug-info matrix

| Combination       | Compile/assemble flags                                                    | Linker                     | Debugger                            |
| ----------------- | ------------------------------------------------------------------------- | -------------------------- | ----------------------------------- |
| GCC C/C++         | `-g3 -O0` (Debug)                                                         | `gcc`/`g++` → `ld` (DWARF) | gdb DAP                             |
| GAS (`.s`/`.S`)   | `gcc -c -g` (or `as -g`), plus `.cfi_*`/`.seh_*` directives where present | `gcc`/`ld`                 | gdb DAP — full source-line stepping |
| NASM              | `nasm -f win64 -g -F dwarf`                                               | `gcc`/`ld`                 | gdb DAP — full source-line stepping |
| Mixed C/C++ + ASM | per file as above                                                         | `gcc`/`g++`                | gdb DAP                             |

Every combination must support source-line stepping, instruction stepping, breakpoints on lines and labels, and correct call stacks through assembly functions (verified in the acceptance tests).

---

## 5. First-run setup & PowerShell bootstrap

On first start (and later from **Tools → Toolchain Setup**), launch a setup wizard that is just as polished as the rest of the app.

### Flow

1. **Detect** everything that's already installed:
   - MSYS2: check `C:\msys64`, registry uninstall keys, `winget list`, and `PATH`. Identify which environments (UCRT64, MINGW32) are present and which packages are installed (`pacman -Q`).
   - Standalone MinGW-w64/WinLibs: `PATH`, common folders (`C:\mingw64`, `C:\winlibs`, …). Confirm that `as` (GAS) is present next to `gcc`.
   - NASM: Program Files, `PATH`, winget, or the MSYS2 `nasm` package.
   - GDB: version must be ≥ 14 for DAP mode. If it's older, offer an upgrade.
2. **Show a summary card** per tool: _Found & verified_ / _Found but broken (with the reason)_ / _Missing_.
3. For missing items, offer **Install automatically** (default) or **I have it, let me point to it**.
4. For "point to it", ask only for what's needed (install root, then auto-derive the binaries; ask for individual binaries only if derivation fails), and offer a file picker _and_ paste. Also ask, when relevant: target architecture(s), which MSYS2 environment to use, and the preferred default GAS syntax (Intel or AT&T).
5. **Validate every tool with a real probe:** compile, link, run and start and stop a GDB debug session on hello-world programs in C, C++, NASM and GAS (Intel and AT&T). Show the exact failing command and stderr, and give a concrete fix suggestion if a probe fails.
6. **Repair loop:** the wizard keeps offering fixes (re-detect, reinstall, choose another path, install a missing MSYS2 package, upgrade GDB) until every selected tool passes, or the user explicitly skips one. **Never persist an unvalidated configuration as "ready."**
7. Persist to `%APPDATA%\Opcode\toolchains.json` with versions, paths and validation timestamps. Re-validate cheaply at startup (existence + version check). Do a full probe only when something changed.

### PowerShell scripts (`/scripts`)

- `Install-Toolchains.ps1` orchestrates the per-tool scripts: `Install-MSYS2.ps1`, `Install-GccToolchain.ps1` (includes GAS, GDB, CMake, Ninja), `Install-NASM.ps1`, `Install-Clangd.ps1`, `Install-Vcpkg.ps1` (optional).
- Use **winget first** where a package exists (`MSYS2.MSYS2`; `NASM.NASM` — resolve IDs at runtime with `winget search`, don't hardcode them). Fall back to official direct downloads with **SHA-256 verification**.
- MSYS2: after installing, run `pacman -Syu` (handle its restart requirement), then `pacman -S --needed mingw-w64-ucrt-x86_64-toolchain mingw-w64-ucrt-x86_64-gdb mingw-w64-ucrt-x86_64-cmake mingw-w64-ucrt-x86_64-ninja mingw-w64-ucrt-x86_64-nasm mingw-w64-ucrt-x86_64-clang-tools-extra`. Install the MINGW32 equivalents only if the user enables 32-bit targets.
- Requirements: idempotent (safe to rerun), resumable after a failure, elevate only the steps that need admin (prefer per-user installs so no elevation is needed at all), structured JSON progress on stdout for the wizard to render, and a full log to `%LOCALAPPDATA%\Opcode\logs\setup-*.log`.
- Run with `-ExecutionPolicy Bypass -NoProfile` scoped to the process. Never change the machine policy. Sign the scripts in release builds.
- Offer an **offline/air-gapped mode**: the user points to a folder of pre-downloaded installers and packages.

---

## 6. Projects, build, run

### Project model

- A project is a folder with `CMakeLists.txt`, `CMakePresets.json` and `opcode.project.json` (IDE-only metadata: template origin, toolchain, default GAS syntax, run/debug profiles). The user can always open the folder in any other CMake tool. **No lock-in.**
- Opening any existing CMake folder, a plain Makefile project (build/run via `make`), or a single `.c/.cpp/.asm/.s/.S` file (a "quick project" in a temp build dir) must work.
- **Configurations:** Debug, Release, RelWithDebInfo, MinSizeRel × architecture (x64 / x86). They're shown as one compact selector in the title bar.

### Build/run/debug commands (all keyboard-accessible, all on the Command Bus)

Configure, Build, Rebuild, Clean, Build current file only, Run, Run without building, Debug, Attach to process, Stop, View assembly output for current file (`-S -masm=intel` / AT&T toggle, with source interleaving via `-fverbose-asm`; **"Save as GAS file"** turns compiler output into an editable `.s` file in the project), View preprocessed output, View object/PE info (sections, symbols, imports, exports via `objdump`/`nm`), and Open MSYS2 shell for the current environment (embedded ConPTY terminal with the correct environment).

### Output & problems

- Problem matchers for GCC, `as`, `ld` and NASM messages → Problems panel + squiggles + click-to-navigate.
- A live build log with collapsible per-target sections, timing per translation unit and a "slowest files" view.

---

## 7. Editing experience & language intelligence

### C/C++

- `clangd` with an auto-generated `compile_commands.json` (CMake `CMAKE_EXPORT_COMPILE_COMMANDS`). Pass `--query-driver` for the MinGW-w64 GCC so system and mingw-w64 Windows headers resolve correctly.
- Completion, signature help, hover docs, go-to definition/declaration/references, rename, code actions, inlay hints, semantic highlighting, clang-format, clang-tidy integration and include-what-you-use hints.
- **Hover documentation** for C/C++ standard library functions and headers (bundle a curated offline doc index from an openly licensed source; link out to the online reference) and Win32 API functions (signature + summary + a link to Microsoft Learn).
- **GCC inline assembly support:** inside `asm`/`__asm__` statements, provide assembly syntax highlighting, opcode hover docs and explanations of constraint strings (`"=r"`, `"m"`, clobbers).

### Assembly (NASM and GAS are first-class, not afterthoughts)

- Separate grammars and language IDs: `nasm` and `gas`. GAS has two modes, Intel and AT&T, detected from `.intel_syntax`/`.att_syntax` directives (which can switch mid-file) and highlighted accordingly. Default mapping: `.asm` → NASM, `.s`/`.S` → GAS. Let the user override per file and per project.
- `asm-lsp` for completion/hover/diagnostics, extended by our **asm-docs plugin**:
  - An **offline opcode database** (x86/x86-64 incl. SSE/AVX/AVX-512 and other modern extensions) built at build time from openly licensed machine-readable sources (e.g. uops.info XML for latency/throughput, x86 instruction reference data). Verify and record each source's license in `THIRD_PARTY.md`.
  - **While typing a mnemonic:** completion list with operand forms in the current syntax (Intel operand order or AT&T operand order with size suffixes like `movq`/`movl`), and a docs side-pane showing description, operands, affected flags, exceptions, CPUID feature flag, latency/throughput per microarchitecture, and the encoding.
  - **Syntax translation helper:** hovering an instruction shows its equivalent in the other syntax (Intel ↔ AT&T). A command converts a selection or a whole GAS file between Intel and AT&T syntax.
  - Hover docs on registers (size/aliases, e.g. `eax` ⊂ `rax`), on directives and macros (NASM `%macro`, `%define`, `times`, `section`; GAS `.macro`, `.rept`, `.irp`, `.section`, `.globl`, `.def`/`.scl`/`.type`, `.cfi_*`, `.seh_*`, and C-preprocessor directives in `.S` files), and on Win64 calling-convention reminders (shadow space, stack alignment, volatile registers, required `.seh_*` prologue directives) when inside a function.
  - Go-to-definition for labels, macros, `%include`/`.include`/`#include` files and `extern`/`.globl` symbols, including across C/C++ ↔ ASM boundaries (symbol index shared with clangd results).
  - Diagnostics: run the assembler on save (debounced, output discarded) and map the errors.
- **Inline machine-code lens (toggleable):** show the encoded bytes and size next to each instruction (assemble in the background) and a running byte offset. This is a signature feature; make it beautiful.

### Editor-wide

Multi-cursor, column selection, smart snippets (per-language snippet packs, including Win32 boilerplate and Win64 asm prologue/epilogue with correct `.seh_*` directives for GAS), a minimap with diagnostic markers, breadcrumbs, a fuzzy file finder, a symbol palette, global search (ripgrep sidecar), split views, Zen mode, format on save, and a hex viewer/editor for binary files.

---

## 8. Libraries, includes and packages

### C/C++ (Package Manager panel)

- **Primary source: MSYS2 pacman** for the active environment (e.g. `mingw-w64-ucrt-x86_64-boost`, `…-asio`). Prebuilt binaries mean installs take seconds.
- **Secondary source: vcpkg** in manifest mode with MinGW triplets (`x64-mingw-static`, `x64-mingw-dynamic`) for libraries MSYS2 doesn't have, or when the user needs a pinned version. vcpkg is installed only on demand.
- A unified, searchable UI over both sources with name, description, version, license, dependencies, source (MSYS2/vcpkg) and install size. One click installs the package and updates `CMakeLists.txt` (`find_package` + `target_link_libraries`). Show a diff before writing. Projects record their dependencies in `opcode.project.json` (and `vcpkg.json` when vcpkg is used), so a fresh clone can restore everything with one command.
- **"Essentials" recommendations** shown on first project creation (opt-in, multi-select): Boost, standalone ASIO, fmt, spdlog, nlohmann-json, Catch2 and GoogleTest, CLI11, range-v3, Abseil, OpenSSL, zlib, SQLite3, libcurl, Dear ImGui, SDL2, GLFW, glm, stb, Eigen, magic_enum, cpp-httplib, protobuf/gRPC (heavy, so mark as such). Suggest more based on project type (e.g. ImGui/SDL for GUI apps).
- An **Include Paths & Libraries view** per target: shows effective include dirs, defines, linked libs and their origin (CMake / MSYS2 / vcpkg / toolchain / manual). Add a manual include/lib via a picker; it writes CMake, never hidden IDE state.

### Assembly libraries & macro packages (asm-package registry)

The asm ecosystem has no standard package manager, so build a minimal one:

- **Registry index** = a git-hosted JSON index (seeded in `/registry`, user can add more index URLs). Each entry: name, description, assembler (NASM / GAS, and GAS syntax mode), arch, license, homepage, download URL(s) + SHA-256, include paths, lib files, and a CMake integration snippet. **Every entry must be verified to assemble with its assembler and link with GCC/`ld`.**
- **Discovery:** a search in the Package panel across the registry index, plus a **"Search GitHub"** option (GitHub search API for repos with NASM or GAS macro libraries and include files). Results are shown with license and stars, and the user chooses what to install. Mark unvetted results clearly.
- Seed candidates (verify each one's license, availability and GCC/`ld` compatibility before adding): NASM macro collections (e.g. NASMX), Win32/Win64 API include sets for NASM, and GAS macro sets for Win64 (prologue/epilogue with SEH, Win32 API call helpers). Because GAS `.S` files use the C preprocessor, GAS packages can also ship plain `#define` constant headers. Where good GAS packages don't exist yet, create and ship a small first-party **`opcode-gas-win64`** macro package (calling-convention helpers, SEH prologue/epilogue macros, common Win32 constants).
- Installed asm packages go into a per-user store, referenced by the project (`opcode.project.json` → `asmPackages`), and wired into CMake include paths automatically.

---

## 9. Debugging (deep, for C/C++ and assembly alike)

All debugging goes through **GDB in DAP mode**. Where DAP or GDB's DAP implementation has gaps, implement them via GDB/MI or `evaluate`-based custom requests in a thin adapter layer inside `opcode-dap-host`, not by forking GDB.

Standard: breakpoints (line, conditional, hit-count, logpoints), function breakpoints, data breakpoints/watchpoints, exception breakpoints (C++ throw/catch via `catch throw`/`catch catch`; Windows SEH exceptions via GDB's signal/exception handling), call stack with mixed C++/ASM frames, locals/autos/watch, hover evaluation, a GDB console/REPL, attach to process, multi-threaded debugging (thread list, freeze/thaw) and core/minidump loading where GDB supports it.

Assembly-specific (via DAP `disassemble`, `readMemory`, `writeMemory`, `stepGranularity: "instruction"` and custom requests where needed):

- **Source-level stepping in `.asm`, `.s` and `.S` files**, exactly like in C, with breakpoints set directly in the assembly source.
- **Disassembly view** synchronized with source (interleaved mode), with Intel/AT&T syntax toggle, symbol names, jump arrows, and breakpoints on any instruction.
- **Register view:** GPRs, RIP and RFLAGS decoded per flag, segment registers, x87/MMX, XMM/YMM/ZMM shown as multiple lane interpretations (i8…f64), and highlighting of changed values after each step. Registers are editable.
- **Memory view:** a hex + ASCII view with multiple formats, follow-pointer, go to expression, live updates, and region info (from `info proc mappings` or the Windows API via a helper).
- **Stack view:** raw stack with annotations (return addresses → symbols, shadow space, saved registers). Warn when an assembly function lacks SEH/CFI unwind info and the call stack may be unreliable.
- Step into/over/out by instruction or by line, run to cursor, set next statement / set RIP.
- **Reverse-ish affordance:** keep a ring buffer of register snapshots from recent steps so the user can see "what changed" history (not true reverse debugging; say so in the UI).
- Module list, PE section view and loaded symbols status.

---

## 10. Claude Code integration & AI-built plugins

### Connection

- A **Claude panel** (dockable) that connects to Claude Code installed on the user's machine. Detect `claude` on PATH. If it's missing, offer to install it (official method) and walk the user through sign-in. Use the **Claude Agent SDK** (TypeScript) from a sidecar process, or the `claude` CLI in headless mode with streaming JSON output — choose in an ADR after checking the current docs.
- Never store or proxy the user's credentials. Claude Code handles its own auth.
- The IDE exposes an **MCP server** (`opcode-mcp`, local stdio/named pipe, enabled only while the panel is active) with tools such as: `list_commands`, `run_command`, `get_diagnostics`, `get_build_log`, `read_open_editors`, `get_selection`, `get_debug_state` (stack/registers/disasm around RIP), `plugin_scaffold`, `plugin_validate`, `plugin_load`, `plugin_reload`, `plugin_unload`, `plugin_logs` and `run_plugin_tests`. Every mutating tool requires user approval in the UI, unless the user has granted that tool for the session.
- Context actions: "Ask Claude about this selection / this compiler error / this crash (with registers + disassembly)", "Explain this instruction sequence" and "Convert this NASM code to GAS (or back)".

### "Build me a plugin" flow

1. The user clicks **New Plugin with Claude** and describes what they want in a prompt dialog. The dialog shows examples, and the user can optionally pick contribution types (panel, command, language, toolchain, template…).
2. The IDE creates a plugin workspace in `%APPDATA%\Opcode\plugins-dev\<name>` containing a scaffold, the **plugin API typings** (`@opcode/api` `.d.ts`), `docs/PLUGIN_GUIDE.md`, three reference plugins, and a `CLAUDE.md` that teaches Claude Code: the manifest schema, contribution points, the activation model, the permission model, the testing harness, and the rule "call `plugin_validate`, then `plugin_load` via MCP, then check `plugin_logs`, fix and repeat until clean".
3. Claude Code builds the plugin in that workspace, validates it, hot-loads it through MCP, and iterates on errors. The user watches progress live in the panel and sees a diff of the generated files.
4. On success: the user tests the plugin live and then chooses **Keep** (moves it to installed plugins), **Revise** (back to Claude with feedback) or **Discard**.
5. Generated plugins run with **least privilege**: the manifest declares permissions (`fs:project`, `fs:any`, `process:spawn`, `network`, `debug`, `editor`), and the user approves them before the first activation, the same as for any third-party plugin.

### Good first test plugins (use them as E2E tests of this flow)

- "Show a live x64 calling-convention cheat-sheet panel that highlights the current function's register usage"
- "Add a 6502 assembler language mode with ca65/ACME syntax highlighting and a build task that runs cc65" (validates that languages and toolchains really are pluggable)
- "A panel that shows the PE imports of the current build output"

---

## 11. Plugin system (public API)

- **Manifest** `plugin.json`: `id`, `name`, `version` (semver), `engine` (API range), `main`, optional `ui` entry, `activationEvents`, `contributes`, `permissions`, `dependencies`.
- **API namespaces** (`@opcode/api`): `commands`, `workspace`, `editor`, `languages` (register LSP servers, grammars, docs providers), `toolchains`, `build`, `debug` (register DAP adapters, custom views), `packages` (register package sources), `templates`, `ui` (panels, status bar items, notifications, quick picks, webview panels), `themes`, `settings`, `tasks`/`progress`, `storage`, `log`.
- **Isolation:** each plugin runs in its own Web Worker. UI contributions are sandboxed iframes talking via `postMessage` through a typed bridge. Native/heavy plugins run as sidecar processes over JSON-RPC.
- **Hot reload** for development, an **extension bisect** command for troubleshooting, and per-plugin CPU/memory/activation-time stats in a Plugin Manager view.
- **Distribution:** a `.opx` file (zip + manifest + signature). The Plugin Manager can install from a file, a URL or a git repo. Prepare for a future marketplace index, but don't build the marketplace now.
- Versioned API with deprecation warnings. Ship API docs generated from the typings.

---

## 12. Templates

Every template is a real, building, debuggable project using GCC/MinGW-w64, with a README, preconfigured run/debug profiles, and x64/x86 variants where it applies. Templates are plugin contributions with parameter prompts (name, arch, Unicode, static/dynamic linking of libgcc/libstdc++, GAS syntax, …).

**C/C++**

- Console app (C), console app (C++23)
- Win32 GUI app (C and C++), with a `windres` resource file, application manifest, DPI awareness and dark-mode title bar
- Windows Service (C++): install/uninstall/start/stop handling, a service control handler, event-log logging, and an "attach debugger to service" profile
- DLL (with a `.def` file and `__declspec(dllexport)` variants) + consumer test app
- Static library + test project (GoogleTest or Catch2)
- COM in-process server (minimal, mingw-w64 headers)
- Direct3D 11/12 or Direct2D starter (using mingw-w64 headers), and an SDL2 + Dear ImGui tool app
- Networking: Boost.Asio / standalone ASIO async TCP echo server + client
- Win32 console tool with CLI11 + fmt + spdlog ("modern starter")

**Assembly**

- NASM x64 console app (links with GCC against the UCRT/kernel32)
- GAS x64 console app — Intel syntax variant and AT&T syntax variant, both with correct `.seh_*` unwind directives
- GAS x86 console app and NASM x86 console app (32-bit, MINGW32 environment)
- NASM x64 Win32 GUI app (MessageBox → window with message loop)
- GAS x64 Win32 GUI app (Intel syntax, `.S` file using the C preprocessor for Win32 constants)
- Mixed C/C++ + ASM: a C++ host calling NASM and GAS functions, demonstrating the Win64 ABI (shadow space, alignment, non-volatile register save), with unit tests
- GCC inline-assembly playground: C functions using extended `asm` with constraints, side by side with the generated code
- Optimized-routine lab: C reference implementation vs a hand-written SIMD asm version (NASM or GAS) + a benchmark harness
- Bootloader / bare-metal x86 (NASM or GAS, flat binary) + QEMU run/debug profile (gdb remote) — **optional**, only if QEMU is detected or installed via setup
- DOS `.COM` program (NASM, 16-bit) + DOSBox-X run profile — **optional**

---

## 13. Look & feel, themes, accessibility

- **Visual identity:** design a custom theme system with semantic tokens (surface levels, accent, syntax roles, diagnostic colors) and an elevation/blur model that uses Windows 11 **Mica/Acrylic** backgrounds where available. Use a custom title bar with integrated configuration/architecture selectors and subtle motion (≤150 ms, reduced-motion aware). Ship a beautiful bundled monospace font with ligature toggle (e.g. JetBrains Mono or Cascadia Code, both OFL) and make every UI font configurable.
- **Built-in color schemes:** two original flagship themes (dark + light) designed for this IDE, plus faithful versions of openly licensed palettes: Solarized Dark/Light, Nord, Gruvbox, Dracula, One Dark-style, Tokyo Night-style and High Contrast. Every theme defines **assembly-specific tokens** (mnemonic families such as data movement/arithmetic/control flow/SIMD, registers by class, directives, macros, labels, immediates, memory operands, AT&T size suffixes and `%`/`$` sigils).
- Import VS Code JSON themes and TextMate `.tmTheme` files.
- **A live theme editor:** change a token and see it everywhere instantly, then export it as a theme plugin.
- **Accessibility:** full keyboard navigation, screen-reader labels (UIA via WebView2), high-contrast mode respected automatically, zoom 50–300% and WCAG AA contrast in all bundled themes.
- **Keymaps:** default + "Visual Studio"-style + "VS Code"-style presets. All keybindings remappable with conflict detection.

---

## 14. Licensing guardrails

- Do not use or redistribute any Microsoft compiler, assembler, linker, debugger or SDK component (`cl`, `ml`/`ml64`, `link`, `vsdbg`/`cppvsdbg`, `cpptools`). They are out of scope.
- The GNU toolchain incl. GAS/binutils (GPL, with GCC runtime library exceptions), MSYS2 packages, NASM (BSD) and GDB (GPL) are installed on the user's machine from official sources. Don't statically embed GPL code in the IDE itself; talk to these tools as separate processes.
- Third-party asm packages: only download them from their official source on the user's machine after showing their license. Never mirror them unless the license allows it.
- Track all third-party code and data in `THIRD_PARTY.md` with license texts. Run a CI check that fails on unknown licenses.

---

## 15. Milestones & acceptance criteria

| #   | Milestone          | Done when                                                                                                                                                                                                                                                                                                           |
| --- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0  | Skeleton           | Tauri app with custom title bar, docking layout, command palette, Command Bus, settings, theming tokens, plugin host loading a "hello" plugin, CI (build + lint + tests + perf benchmark harness). Cold start within budget.                                                                                        |
| M1  | Editor & languages | Monaco integrated; C/C++ via clangd; NASM and GAS (Intel + AT&T) grammars + asm-lsp; asm-docs plugin with opcode DB, hover + completion docs pane, Intel ↔ AT&T hover translation; file explorer, search, terminal (ConPTY). Latency budget met.                                                                    |
| M2  | Toolchains & setup | Detection, setup wizard, PowerShell installers, probe validation and repair loop. On a clean Windows 11 VM: the wizard installs everything and all hello-worlds (C, C++, NASM, GAS Intel, GAS AT&T) pass. On a machine with an existing MSYS2/NASM install: everything is detected and validated with no reinstall. |
| M3  | Build & run        | CMake/Ninja project model, presets, problem matchers, build log, run profiles, asm output (incl. "Save as GAS file") / preprocessed / PE info views. All non-optional templates from Section 12 build and run for x64 (and x86 where offered).                                                                      |
| M4  | Debugging          | gdb DAP integration with disassembly, registers, memory, stack views and instruction stepping. Mixed C++/ASM template: the user can step by source line from C++ into NASM and GAS code and back, step by instruction, watch registers change, edit memory, and see a correct call stack inside assembly functions. |
| M5  | Packages           | Unified MSYS2 + vcpkg package panel with essentials; one-click Boost + ASIO in a new project builds and runs. Asm registry + GitHub search + `opcode-gas-win64`; installing a macro package wires includes automatically.                                                                                           |
| M6  | Plugins & Claude   | Public API v1 + docs + typings; Plugin Manager; IDE MCP server; Claude panel; the "build me a plugin" flow succeeds end-to-end for all three test plugins in Section 10.                                                                                                                                            |
| M7  | Polish             | Flagship themes, theme editor, keymaps, accessibility audit, perf audit against every budget, installer (MSIX or NSIS via Tauri bundler) with auto-update, user guide.                                                                                                                                              |

For each milestone, also add **E2E tests** (tauri-driver/WebDriver) for its happy paths and **at least one failure path** (a missing tool, broken path, compile error, or plugin crash).

---

## 16. What to deliver first (right now)

1. `docs/ARCHITECTURE.md` + ADR-001 (stack), ADR-002 (debugging via GDB DAP + gap-filling strategy), ADR-003 (plugin isolation), ADR-004 (Claude integration mechanism).
2. A list of open questions or risks you found in this spec, each with your recommended answer.
3. Then implement **M0**.
