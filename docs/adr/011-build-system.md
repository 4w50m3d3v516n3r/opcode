# ADR-011: Build & run — CMake presets without lock-in, executed by the core

Status: Accepted (M3)

## Context

Spec §6: a project is a folder with `CMakeLists.txt`, `CMakePresets.json` and
`opcode.project.json`; existing CMake folders, plain Makefiles and single
files must work; configurations Debug/Release/RelWithDebInfo/MinSizeRel ×
x64/x86; problem matchers; a build log with per-target sections, per-file
timings and a slowest-files view; run profiles; assembly, preprocessed and PE
views. The user must be able to open the folder in any other CMake tool.

## Decision

1. **New crate `opcode-build`** (no Tauri): project detection, presets,
   CMake/Ninja/make/quick-build command plans, problem matching, `.ninja_log`
   timings, the CMake File API reader, views, and the template engine. The app
   (`core/opcode-app/src/build.rs`) runs the plans in the validated toolchain
   environment of the active architecture and streams events to the UI.
2. **Presets carry no machine paths.** Generated presets are named
   `<arch>-<config>` (`x64-debug`, `x86-release`, …), use Ninja, binary dir
   `build/<preset>`, and set `CMAKE_BUILD_TYPE` and
   `CMAKE_EXPORT_COMPILE_COMMANDS`. Outside Opcode they work from an MSYS2
   shell of the matching environment. Inside Opcode the core adds
   `-DCMAKE_TOOLCHAIN_FILE=<profile>\cmake\toolchain-<arch>.cmake`, generated
   from the toolchain plugins' declarative `cmake` variables
   (`cmakeToolchainFile()`, ADR-009) and the validated tool paths. A CMake
   folder without matching presets is configured the same way with explicit
   `-S/-B/-G Ninja` arguments.
3. **Targets come from the CMake File API** (`codemodel-v2`): executables,
   artifacts and their build folders, for the run target picker and the
   default run profile. No parsing of CMakeLists.
4. **The architecture selects the environment** (Q24): `toolchains.json` v2
   keeps one validated environment per architecture; builds, runs, the MSYS2
   shell and language servers use the one for `build.architecture`.
5. **Problem matchers are plugin contributions** (`problemMatchers()`): line
   regexes with capture groups for file, line, column, severity and message,
   from the GCC, NASM and CMake toolchain plugins. Relative paths resolve
   against the step's working directory.
6. **Build log** sections come from Ninja's progress lines
   (`CMakeFiles/<target>.dir/…`, link lines matched to File API artifacts);
   timings per translation unit come from the `.ninja_log` lines that the
   build appended.
7. **clangd** gets the active preset's `compile_commands.json` copied to
   `build/compile_commands.json`, which clangd finds without configuration.
8. **Quick projects** (a single `.c/.cpp/.asm/.s/.S` file): built into
   `%LOCALAPPDATA%\Opcode\quick\<hash>` with the plugins' `defaultFlags`.
9. **Runs** use the integrated terminal (ConPTY) with the toolchain variables,
   so MinGW runtime DLLs resolve without static linking.
10. **Templates are plugin contributions** (`contributes.templates`): a folder
    of files plus parameters; the core renders `{{name}}`,
    `{{#flag}}…{{/flag}}` and `{{^flag}}…{{/flag}}` in file contents and
    names, and per-file `when` conditions. Templates name the MSYS2 packages
    they need; missing packages are offered for installation through the M2
    installer.

## Consequences

- No lock-in: a template project builds with `cmake --preset x64-debug` in an
  MSYS2 UCRT64 shell, and with any CMake-aware IDE.
- A toolchain change on an existing build folder needs "Configure (fresh)"
  (CMake caches compilers); the build service offers it when the configured
  compiler differs from the validated one.
- NASM objects carry no DWARF until ADR-010 is decided (M4).
