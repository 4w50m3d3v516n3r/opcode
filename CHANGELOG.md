# Changelog

## M2 — Toolchains & setup

Detection, the setup wizard, PowerShell installers, validation probes and the
repair loop. Toolchains are declarative plugin contributions executed by the
core (ADR-009).

**Added**

- `opcode-toolchain`: environments (MSYS2 UCRT64/MINGW32, standalone
  MinGW-w64/WinLibs, per-tool overrides), detection from the setting,
  `C:\msys64`, the registry and PATH, version checks with minimums (GDB ≥ 14),
  and `toolchains.json` with per-tool fingerprints for a cheap startup check
  ("stale" when a tool changes).
- Toolchain plugins `toolchain-gcc`, `toolchain-nasm`, `toolchain-cmake` with
  probes that build, run and debug real programs: C, C++, GAS Intel (`.S`
  through the C preprocessor) and AT&T, both with `.seh_*` unwind
  directives, NASM linked with GCC, CMake + Ninja, a GDB breakpoint session
  and a GDB DAP handshake. A failure keeps the exact command, exit code,
  stderr, a plain-language hint and a fix action.
- Toolchain Setup wizard: opens on first start, shows each environment and
  tool as found/missing/too old/broken, installs missing tools, lets you point
  to a folder or a single program, skip tools, choose x86 and the default GAS
  syntax, validate with live results, and runs the repair loop (install →
  re-detect → re-validate). Nothing is saved as ready unless every check
  passed or the tool was skipped.
- Installers (`scripts/Install-*.ps1`): MSYS2 via winget (id resolved by
  exact match) or the newest dated GitHub release verified against its
  SHA-256 digest, first-start initialisation and core update, packages with
  `pacman --needed` (no reinstalls), full update for too-old tools, NASM via
  MSYS2 or winget, clangd, optional vcpkg, offline folders. Idempotent,
  resumable, JSON progress for the wizard, logs in
  `%LOCALAPPDATA%\Opcode\logs`, no elevation. 23 Pester tests.
- A unified task API with status-bar progress and cancel. Status bar
  toolchain item (ready / not ready / changed). "Open MSYS2 Shell" terminal,
  and language servers now run in the validated environment.

**Acceptance (this machine)**

| Case                                                                                  | Result                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing install (`C:\msys64`: GCC 16.1, GDB 17.2, NASM 3.01, clangd; no CMake/Ninja) | Detected without reinstalling anything; the repair loop installed only CMake, Ninja and their dependencies (verified in `pacman.log`); all 8 probes passed; Ready                                                            |
| Clean install (isolated folder, real scripts; no VM available, Q25)                   | MSYS2 from the 2026-11-20 release, SHA-256 verified, initialised and updated; GCC 16.2, GDB 18.1, NASM 3.02, CMake 4.5, Ninja, clangd 23 installed in ~4 min (2.2 GB); all 8 probes passed, in the probe test and in the app |
| Failure paths                                                                         | Broken tool → failed probe with command, fix and "not ready"; first install attempt failed and the rerun resumed                                                                                                             |

**Tests:** 49 Rust (+1 toolchain integration test, opt-in), 87 unit, 23
Pester, 23 E2E (M0 + M1 + M2).

**Found / decided during M2**

- NASM cannot emit DWARF for win64, so the spec's NASM source-line debugging
  cannot work as written (ADR-010, Q23, decision at M4).
- Windows PowerShell 5.1 pitfalls fixed and guarded by tests: non-ASCII
  characters in BOM-less scripts break parsing; native stderr aborts a script
  under `ErrorActionPreference = Stop`; `-File` passes `a,b` as one string.
- winget's search for "MSYS2" also returns an unrelated package; ids are
  matched by publisher segment.
- repo.msys2.org publishes only GPG signatures; SHA-256 comes from GitHub's
  asset digests.
- Release-build only (caught by E2E): Tauri's resource dir is a `\\?\` path,
  for which PowerShell 5.1 leaves `$PSScriptRoot` empty; and a single-file
  resource mapped to `scripts/setup/` was copied as a file named `setup`.

## M1 — Editor & languages

Monaco, C/C++ via clangd, NASM and GAS (Intel + AT&T) with asm-lsp and the
asm-docs opcode database, Explorer, search and terminal. Acceptance verified
on Windows 11 x64 (release build, WebView2 157, clangd 22.1, asm-lsp 0.10.1).

**Added**

- Monaco editor, loaded on demand (not part of the startup bundle): one shared
  editor instance moved between tabs, view state per file, dirty markers,
  save/save all, unsaved-changes prompt on close, encoding preserved (UTF-8,
  UTF-8 BOM, UTF-16 LE/BE, Windows-1252), external changes reloaded, binary
  and >64 MB files refused with a clear message.
- Workspace: open folder (dialog, command line or last folder), Explorer with
  keyboard navigation, new file/folder, rename, delete to the Recycle Bin, a
  coalesced file watcher, Go to File (Ctrl+P, gitignore-aware).
- Search in files: ripgrep's crates in-process (ADR-006), regex/case/word
  toggles, include/exclude globs, streamed results, cancellation.
- Integrated terminal: ConPTY + xterm.js, multiple sessions, themed, shells
  keep running while the panel is hidden.
- Language servers as plugin contributions (`contributes.languageServers`),
  started on demand and restarted with backoff. The LSP client covers hover,
  completion, signature help, go to definition/declaration, references,
  rename, formatting, document symbols and diagnostics, with a Problems panel
  and status bar items.
- `lang-c-cpp`: clangd for the MinGW-w64 target (headers incl. `<windows.h>`
  resolve without compile_commands).
- `lang-nasm` and `lang-gas`: grammars with mnemonic families, register
  classes, directives, macros, immediates, memory operands, AT&T `%`/`$` sigils
  and size suffixes. GAS switches between AT&T and Intel on
  `.intel_syntax`/`.att_syntax` mid-file and highlights C preprocessor lines in
  `.S` files.
- `asm-docs`: 1,909 mnemonics (+46 aliases) generated from Intel XED
  (ADR-005), original descriptions, register/directive/Win64-ABI help; hover
  and completion in NASM and GAS, an Instruction Docs pane that follows the
  cursor (forms, APX forms, flags, CPUID), Intel ↔ AT&T translation of the
  hovered line, and commands to convert a GAS file or a selection.
- `asm-lsp` plugin: definitions, references and symbols from asm-lsp.
- Plugin API v0.2: `languages` (hover/completion providers), `editor`
  (cursor events, active document, edits behind the `editor` permission),
  Markdown panels, `context.baseUrl`; contributions `languages`, `grammars`,
  `languageServers`, `panels`; activation on `onLanguage:<id>`.

**Measured (release build, this machine)**

| Budget                                         | Result                                                                                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Cold start < 800 ms                            | median **461–496 ms** across two 10-run benchmarks, p95 ≤ 543 ms                                                                       |
| Open 100k-line file < 300 ms, smooth scrolling | **103 ms**; scroll frames median 16.7 ms, p95 ≤ 21 ms                                                                                  |
| Keystroke → paint (ADR-008)                    | **299/300** keystrokes visible in the next frame; editor work p50 1.9 ms, p99 4.6 ms; presentation median 24 ms = plain-input baseline |
| Plugin hot reload < 500 ms                     | asm-docs incl. its 320 KB database: **42 ms**                                                                                          |
| Idle RAM < 300 MB                              | **IDE 246 MB** (budget applies to the IDE, Q4); language servers reported separately: clangd 157–201 MB, asm-lsp 18 MB                 |

**Tests:** 32 Rust, 87 unit (UI, plugins, DB generator incl. 41 translator
cases), 17 E2E (M0 + M1) incl. failure paths: missing language server,
closing an unsaved editor, invalid plugin manifest, crashing plugin.

**Fixed / learned during M1**

- A UI reload left language servers and shells running; they are now stopped,
  and spawn generations keep a late exit from removing a fresh server.
- Search tests raced on a shared fixture directory.
- The opcode generator dropped registers encoded in the opcode byte
  (`mov r64, imm64`) and showed "N/A" CPUID entries; both covered by tests.
- Smooth caret animation while typing cost a presentation frame; it now
  animates only explicit moves.
- clangd picked up headers from another GCC via `C_INCLUDE_PATH`; servers start
  without those variables (Q19).

## M0 — Skeleton (0.1.0)

Shell, Command Bus, settings, theming, plugin host, CI. Acceptance verified on
Windows 11 x64 (WebView2 157).

**Added**

- Tauri 2 app with a custom title bar (search launcher, configuration and
  architecture selectors, window controls), Mica backdrop and a hidden-until-ready
  window, so there is no white flash.
- Dock layout with four zones (left, editor area, right, bottom), tabbed
  panels, drag-to-dock with a dock guide, a keyboard path (`View: Move Panel…`),
  resizable sashes and persistence to settings.
- Command Bus in the Rust core: one registry for core, UI and plugin commands,
  JSON-Schema argument validation, routing of remote handlers, 30 s timeout.
- Command palette and quick pick with fuzzy ranking, match highlighting,
  keybinding hints and recently used commands first; live theme preview.
- Keybindings with chords (`Ctrl+K Ctrl+T`), layout-independent physical keys,
  plugin contributions and conflict reporting.
- Settings service: schema-validated, layered, atomic writes; invalid user
  values are ignored with a diagnostic instead of breaking startup. A
  schema-driven Settings editor.
- Semantic theme tokens (58, including assembly roles), and the flagship
  themes Opcode Dark and Opcode Light shipped as the `themes-core` plugin.
- Plugin host: manifest discovery and validation without running plugin code,
  lazy activation, one Web Worker per plugin, typed RPC with permission checks,
  hot reload, crash isolation with backoff restart, and a Plugins panel with
  status and activation times. Includes the `hello` smoke-test plugin.
- `@opcode/api` v0.1.0: typings, manifest JSON Schema and worker runtime.
- CI: Biome, tsc, clippy, rustfmt, unit tests, npm and cargo-deny license
  checks, GNU-target build check, E2E and the startup benchmark.

**Measured (release build, this machine)**

| Budget                     | Result                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Cold start < 800 ms        | median **399 ms**, p95 663 ms over 10 runs (wall clock including process start and exit; first run 435–619 ms across sessions) |
| Release binary             | 7.7 MB, static VC runtime (depends only on Windows' own UCRT)                                                                  |
| Plugin hot reload < 500 ms | **29 ms**                                                                                                                      |
| Plugin activation          | 16–29 ms                                                                                                                       |

**Tests:** 16 Rust unit tests, 28 UI unit tests (incl. WCAG AA contrast of
bundled themes) and 6 E2E tests (incl. failure paths for an invalid manifest
and a crashing plugin).

**Fixed during M0**

- JSON files with a UTF-8 BOM (written by Windows PowerShell 5.1 and some
  editors) were rejected; plugin manifests and settings now accept them.
- Lock keys (NumLock/CapsLock/ScrollLock) could break a pending key chord.
- Dark theme muted text failed WCAG AA on overlays (4.25:1). It is now 4.9:1.
