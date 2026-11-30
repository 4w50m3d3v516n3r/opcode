# ADR-009: Toolchains — declarative plugin contributions, executed by the core

Status: Accepted (M2); §4 amended by ADR-011 (M3): `toolchains.json` v2 keeps one validated environment per architecture.

## Context

Spec §4/§5: a toolchain plugin implements `detect()`, `validate()`,
`environment()`, `cmakeToolchainFile()`, `debugAdapterFor()`,
`problemMatchers()`, `defaultFlags()`. Assemblers must be pluggable (FASM,
YASM, ca65 later). Setup must detect what exists, install what is missing,
validate with real compile/link/run/debug probes, and never persist an
unvalidated configuration as ready.

Plugin code runs in Web Workers without process access (ADR-003). Detection
must also run at startup without executing plugin code, which ADR-003 forbids
because of the cold-start budget.

## Decision

1. **Toolchains are declarative contributions** (`contributes.toolchains`):
   tools (executable name, version arguments and regex, minimum version,
   MSYS2 package name pattern, required/optional) and probes (source files,
   command steps with `${tool:<id>}`/`${dir}` variables, expected output,
   failure hints with fix actions). The **core executes them**: detection,
   version checks, probes, environment. A new assembler is a new plugin with a
   `toolchains` entry and no core change. M3 adds `cmakeToolchainFile`,
   `problemMatchers` and `defaultFlags` as further declarative fields.
   Imperative toolchain logic, if ever needed, goes into a sidecar plugin
   (M6) speaking the same model.
2. **Environments are core concepts.** An _environment_ provides a set of bin
   directories and a variable set:
   - MSYS2 subsystems (UCRT64 for x64, MINGW32 for x86): roots come from the
     `toolchains.msys2Root` setting, `C:\msys64`, MSYS2 uninstall entries in
     the registry, and PATH;
   - standalone MinGW-w64/WinLibs folders found on PATH or common locations.
     Single tools can be overridden by path (e.g. NASM from Program Files).
     Environment variables: the environment's bin first, then the system
     directories; foreign compiler variables (`C_INCLUDE_PATH`,
     `CPLUS_INCLUDE_PATH`, `CPATH`, `LIBRARY_PATH`, `GCC_EXEC_PREFIX`,
     `COMPILER_PATH`) are removed (Q19).
3. **Validation = probes in a scratch folder**: C, C++, GAS Intel and AT&T
   (`.S` through the C preprocessor), NASM linked with GCC, CMake + Ninja
   configure/build, GDB breakpoint session, and a GDB **DAP handshake**
   (`gdb -i dap` initialize/disconnect, needed by M4). Every result keeps the
   exact command line, stdout/stderr, exit code and duration, plus a fix
   suggestion.
4. **`toolchains.json`** (`%APPDATA%\Opcode`) stores the environment, tool
   paths, versions, a fingerprint (size + mtime) per executable, skipped tools,
   preferences and the probe summary. `status: "ready"` is only written after
   every selected tool passed or was explicitly skipped. Startup does the
   cheap check (paths exist, fingerprints unchanged); any change marks the
   configuration _stale_ and the UI asks for a re-validation.
5. **Installation is PowerShell** (`scripts/Install-*.ps1`, spec §5), run by
   the core with structured JSON progress on stdout and a log in
   `%LOCALAPPDATA%\Opcode\logs`. MSYS2 comes from winget (`MSYS2.MSYS2`, id
   resolved by exact match) or the newest dated GitHub release of
   `msys2/msys2-installer`, verified against the SHA-256 digest GitHub
   publishes for the asset (repo.msys2.org itself only publishes GPG
   signatures). Packages come from pacman with `--needed`, so reruns are
   no-ops. Per-user locations are preferred, so no elevation is needed.

## Consequences

- Toolchain plugins cannot run arbitrary detection code. That is the price
  of zero plugin code at startup and of a single place that spawns processes.
- One probe set validates the combination the user will actually build with
  (e.g. NASM objects linked by that GCC).
- A clean-machine acceptance run needs a VM. In development it is approximated
  by installing MSYS2 into an isolated folder with the same scripts.
