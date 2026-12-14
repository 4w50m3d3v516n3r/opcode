# Changelog

## 0.4.0

**New**

- **German interface.** Opcode follows the language of Windows; the setting
  `ui.language` picks English or German, and the menus and windows switch
  right away. The editor's own texts (find box, command palette) follow after
  Help > Reload Window. Messages of the compiler, GDB, the language servers,
  the refactoring engine and Opcode's log stay English.
- **Output, Build, Debug Console and Terminal can be cleared**: a button at
  the top right, the context menu (with Copy), and commands you can give
  keys.

**Fixed**

- **Windows can be dragged from one dock to another again.** Drop a tab on
  another group, between its tabs, or on the dock guide; Esc cancels.

## 0.3.5

**Fixed**

- The Output showed `debug: scopes: list index out of range` at each stop
  while debugging: the Variables window first asked for the variables of the
  stop before. The debug windows now wait for the new call stack, and load
  once per stop instead of twice.

**Changed**

- The Variables window shows arguments and locals right away, and what you
  open or close stays that way while you step. It used to close everything
  at each step.

## 0.3.4

**Fixed**

- **The debugger no longer loses track of the program.** F5, F10 or F11
  pressed while the program was running (during a long Step Over, for
  example) marked it as stopped, and later stops were then not shown: the
  editor stayed on an old line although GDB had stopped at the next one.
  These keys now do nothing until the program stops. The same happened when
  Continue was pressed before all debug windows had their data.

## 0.3.3

**Fixed**

- **The Debug Console shows a program's output as it is written.** Output
  without a newline (`printf("%i", y)`, a prompt, a progress display) did not
  appear at all, not even at the end of the program, because GDB passes on
  whole lines only. `\b` and `\r` now work as in a console window.
- Debugged programs that print UTF-8 text: umlauts came out garbled, and some
  characters (`Á`) stopped all further output.
- The Debug Console stays where it is when you scroll up to read while the
  program writes, and programs that write a lot no longer flood it.

## 0.3.2

**Added**

- The editor's context menu has a **Refactor** submenu with the refactorings
  that apply to the name, literal or selection under the mouse, and their
  shortcuts. The Menu key and Shift+F10 open it at the cursor.
- Refactor… (Ctrl+Shift+R) and the light bulb (Ctrl+.) list the refactorings
  of Opcode's engine too, not only clangd's.
- The editor's context menu also has Toggle Breakpoint, View Assembly Output
  (C and C++ files) and, while debugging is paused, Run to Cursor and Set
  Next Statement.
- The Explorer has a context menu: new file or folder there, rename, delete,
  copy the path, open in Windows' File Explorer or in a terminal. A new file
  or folder is shown and selected in the tree.

**Fixed**

- The Ctrl+. list was blank after a refactoring preview or an assembly view
  had been closed.
- **Refactorings in files that include `<windows.h>` or `<immintrin.h>`.**
  The engine read GCC's intrinsics headers, gave up after 20 errors in them
  and looked only at the part of the file before: uses could be missed, and
  code that does not compile could be rated _Safe_. It now reads the whole
  file, with Clang's own headers, and reports errors after a missing header
  too.
- Extract Function refuses code that uses an enumerator, type, structured
  binding or `using` declared in the function, and says which; it could
  write a function that does not compile.
- Extract Function in a namespace puts the new function directly before the
  old one, not before the namespace, and works in member functions defined
  outside their class.
- Change Signature refuses a change after which calls of another overload
  would silently call the changed function.

## 0.3.1

**Added**

- `format.braceStyle` (Settings > C/C++): Format Document can put opening
  braces on their own line: for functions, classes and namespaces (`linux`,
  K&R), for functions with `else` and `catch` on a new line (`stroustrup`),
  or everywhere (`allman`). The default, `attach`, keeps them on the same
  line. A project's `.clang-format` still decides where it exists. New
  Project writes its C and C++ files with the same braces.

**Changed**

- Format Document in C and C++ runs clang-format itself instead of asking
  clangd. Without a `.clang-format`, it keeps the file's indentation
  instead of LLVM's two spaces.

## 0.3.0

**Added**

- Refactoring with a preview (refactoring spec, milestone R0):
  - **Starting one:** Edit > Refactor (Ctrl+Shift+R), the light bulb
    (Ctrl+.), the editor's context menu, and Rename Symbol (F2) list clangd's
    refactorings and fixes.
  - **The preview** shows every change per file, with checkboxes, a
    side-by-side diff, warnings, blockers and a confidence badge.
  - **Apply and undo:** applying changes all files in one step, and one
    undo reverts it everywhere.
  - **Guards:** files outside the folder, toolchain headers, build output
    and vendor folders are never changed.
- The refactoring engine's own refactorings (milestone R1), under
  Edit > Refactor. They check every configuration of the project and refuse
  with the reason when a change would not be safe (macros, dependent names
  in templates, name clashes, inactive `#ifdef` branches):
  - **Rename Symbol** (F2) in place: Enter applies a Safe rename,
    Shift+Enter opens the preview.
  - **Rename or Move File…**: `#include`s and CMake lists follow.
  - **Safe Delete** (Alt+Delete), **Extract Variable…** (Ctrl+Alt+V),
    **Extract Function…** (Ctrl+R Ctrl+M) and **Inline** (Ctrl+R Ctrl+I)
    for local variables, type aliases and free functions.
  - **Move Definition to Source / to Header**, **Move to File…**, **Move
    to Namespace…** and **Create Matching Header/Source**. New sources are
    added to the CMake list next to them.
- **Change Signature…** (Ctrl+R Ctrl+S, milestone R2): a dialog reorders,
  renames, adds and removes parameters, changes defaults, the return type,
  `const`, `noexcept` and `[[nodiscard]]`. Declarations, overrides in the
  whole hierarchy and every call follow; a new parameter gets its default,
  a value or a TODO marker at the calls. It refuses when a call is in a
  macro, the function's address is taken, or a removed parameter is used.
- **Introduce Parameter Object…**: the chosen parameters become a struct
  that every call builds; the bodies read its members.
- **Class Members > Make Static** and **Make Const**, only when proven: a
  body that uses `this`, or that changes a member, is refused with the
  place.
- **Class Members > Convert to Free Function** and **Convert to Member
  Function**: the object becomes the first parameter, or the first
  parameter becomes the object, at the definition and every call.
- **Macros and C Linkage > Make Definitions File-Local** and **Struct to
  Opaque Handle…**: `static` for what no other file uses; a struct's
  definition leaves its header, optionally with create and destroy.
- **Macros and C Linkage > Macro to Constant / Macro to Function**: from
  the preprocessor's record of every expansion in every configuration;
  what cannot follow is listed and blocks the change.
- **Macros and C Linkage > Add Const to Pointer Parameters**: proven by
  clang's mutation analysis and a recheck of every caller.
- **Edit > Refactor > Replace Literal with Constant…**: `constexpr`,
  `static const`, `#define` or `enum` by language; this literal, every
  equal one in the function, or in the file.
- **Class Members > Extract Interface / Superclass / Class, Pull Members
  Up, Push Members Down**: a dialog chooses the members; what would break
  (a member left behind, a constructor initializing a moved field, a use
  through the base) is listed and blocks the change.
- **Class Members > Encapsulate Field…**: a getter and a setter,
  const-correct; every use outside the class goes through them, and what
  cannot (its address, a non-const reference) is listed.
- After applying, a rename, an extract function or a move builds the
  project and offers **Roll back** when it adds an error or breaks a test.
  Before changing five files or more in a git working tree with uncommitted
  changes, Opcode offers a stash entry or a WIP commit.
- `opcode-refactord`, the refactoring engine, parses a refactoring's result
  before it is applied. Errors the refactoring would add are shown as
  warnings in the preview. The engine restarts with backoff after a crash.
  It ships with its LLVM libraries, which makes the installer about 49 MB.

**Fixed**

- A language server that sent an unreadable message stayed running with its
  requests left waiting forever. It is now stopped, so it restarts like
  after a crash.
- A program that printed and exited quickly could leave its terminal blank:
  output that arrived before the terminal was set up was dropped. It is now
  shown, followed by the exit code.
- A quick workspace search could say "2 results in 2 files" and list none:
  results that arrived before the search had started on the UI's side were
  dropped. They are now listed. A search started while an earlier one was
  still starting no longer shows the earlier one's results.
- With Just My Code, Step Into could go into the C++ standard library
  (`std::vector::size`) when the compiler recorded its headers under a path
  other than the MSYS2 folder. Functions in `std::`, `__gnu_cxx::` and
  `__cxxabiv1::` are now skipped by name as well.
- Build Current File Only and the assembly and preprocessed views said a
  file was not compiled by the project when the project was opened through
  an 8.3 short path (`C:\Users\RUNNER~1\…`): the compile database lists it
  under its long name.
- The MSYS2 installer's dry run failed when GitHub refused the release
  lookup (rate limits on shared addresses). A dry run now notes it and goes
  on; a real install still stops.

**Changed**

- Rename (F2) now opens the Refactoring Preview instead of changing the
  files at once.

## 0.2.2

**Fixed**

- The Debug Console showed the program's output only when the program
  ended: while it was stopped at a breakpoint, its `printf` output was
  missing. GDB reads the output from a pipe, which the C runtime fully
  buffers. When the program enters `main`, Opcode now makes its stdout and
  stderr unbuffered (UCRT and msvcrt; programs without the C runtime are
  left alone), so the output appears as it is written.

## 0.2.1

**Added**

- **Delete** on every plugin in the Plugins panel removes it for good, not
  just disables it: after a confirmation its folder and stored data go to
  the Recycle Bin, its permission grant and its `plugins.disabled` entry are
  removed, its windows close and the list refreshes. Works for installed
  plugins and plugins in development (`plugins-dev`), which had no way to
  be removed before. Bundled plugins cannot be deleted (the button is
  dimmed). The command **Uninstall Plugin** is now **Delete Plugin…**.

**Fixed**

- Breakpoints in a file opened through a link or junction to another folder
  or drive (`F:\src` → `E:\src`) never bound, and the program ran through
  without stopping. GDB only knows the real path from the debug info; the
  breakpoints now go to GDB under it, and files open under their real path.
- When the program ran to its end, the debug windows flashed up and
  vanished with its output. The Debug Console now stays in front after the
  session, with the output, the exit code and each breakpoint that never
  bound.

## 0.2.0

**Changed**

- **Visual Studio-style shell.** A real **menu bar** (File, Edit, View,
  Project, Build, Debug, Tools, Window, Help) with shortcuts, check marks,
  submenus and the Windows keyboard model (Alt+letter, Alt, arrows, Esc).
  Plugin commands appear under **Tools**, one submenu per category.
  Under it, three **toolbars** (Standard, Build, Debug; **View > Toolbars**):
  configuration, platform, run profile and program arguments sit next to
  **Start**. The command palette, its search box in the title bar and the
  activity bar are gone; pick lists for commands that ask (Go to File,
  Attach to Process, Color Theme, …) stay.
- **Tool windows in tab groups.** Each dock holds several groups, side by
  side at the bottom and stacked on the left and right, so several windows
  are visible at once. Drag a tab onto another group or onto the dock guide
  to make a new group; the line between groups resizes them. A tool
  window's tab can be closed; the View menu brings it back, and a closed
  window stays closed after a restart.
- **Debug layout.** As in Visual Studio, debugging switches to its own
  window layout and back when it ends: Variables/Watch, the Debug Console
  and the **Output** (with Build log, Problems, Terminal) side by side at
  the bottom, Call Stack/Breakpoints above Registers on the right. The
  Output no longer disappears behind a debug window. Both layouts remember
  changes (`workbench.layout`, `workbench.layoutDebug`); **Window > Reset
  Window Layout** resets the one showing. Saved layouts from earlier
  versions are converted.
- The title bar shows the open folder and the debug state (_Debugging ·
  Running_, _Debugging · Paused (breakpoint)_).
- The first stop of a debug session no longer brings Call Stack and
  Variables to the front: the debug layout shows them already. An
  exception still does.
- Removed: **Show All Commands** (Ctrl+Shift+P, F1, the Visual Studio
  keymap's Ctrl+Q). Renamed: Toggle Primary Side Bar / Secondary Side Bar /
  Panel → Show/Hide Left / Right / Bottom Dock, Move Panel → Move Window,
  Reset Layout → Reset Window Layout. New: Close All Documents, Show/Hide
  Toolbar. Select Build Configuration, Select Target Architecture and
  Select Run Profile take an optional value.

**Added**

- `LICENSE` (MIT).

**Docs**

- User guides (English and German) and all screenshots show the new
  shell; a new section describes the menus, toolbars and the debug layout.

## 0.1.1 – 0.1.5

**Docs**

- The user guide now has 28 screenshots of the real app, following one
  project (Mixed C++ + Assembly) from Toolchain Setup through build,
  assembly views, debugging, packages, Claude, plugins and themes, and
  explains every view in detail.
- German user guide: `docs/USER_GUIDE.de.md`.
- `tests/e2e/screenshots.mjs` retakes the screenshots (`node
tests/e2e/screenshots.mjs [name ...]`), driving the release app like the
  E2E suite; `OPCODE_SHOTS_REAL_CLAUDE=1` uses the real Claude Code for the
  Claude shot.

**Changed**

- Debugging moved into a **debug toolbar** under the title bar: run
  profile, program arguments, Start/Continue (with Start and Stop at main,
  Run Without Debugging and Attach in its menu), Run Without Debugging,
  Pause, Stop, Restart, Step Over/Into/Out, Run to Cursor, step by
  instruction (**asm**) and a **Windows** menu for every debug window. The
  toolbar is always there; buttons that do nothing right now are dimmed.
- The Run & Debug side bar is gone. Call Stack, Breakpoints and Modules
  are panels on the right, Variables and Watch at the bottom; they can be
  re-docked like any panel. The first stop of a session opens Call Stack
  and Variables. New commands: Show Call Stack, Show Variables, Show Watch,
  Show Breakpoints, Show Modules. The Visual Studio keymap's Ctrl+Alt+C
  opens Call Stack, the VS Code keymap's Ctrl+Shift+D opens Variables.

**Added**

- **Program arguments** for the program being debugged or run: a field in
  the debug toolbar (or **Set Program Arguments…**), remembered per project
  and run profile. Quotes group arguments with spaces; empty keeps the run
  profile's arguments. `debug_start` takes `args` to replace them.

- The updater signing key is now password-protected.
  `release/New-UpdaterKey.ps1` creates the key with a random password,
  stores the password encrypted for the release account (DPAPI) and writes
  the public key into `tauri.conf.json`. `New-Release.ps1` reads it from
  there (or `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, or asks) and checks it
  before the build. Before, the release build stopped at a password prompt:
  the key had an empty password, which PowerShell cannot pass through an
  environment variable.
- New updater public key. Installs of 0.1.0 that set `updates.endpoint`
  cannot verify updates signed with it and must install the next version by
  hand (0.1.0 does not check for updates by default).
- Welcome page: Keyboard Shortcuts, Plugins and Claude instead of the
  "Say Hello" test plugin; the stale "Milestone M1" note is gone.
- Plugin cards wrap their buttons in a narrow side bar instead of cutting
  off **Disable**.

**Fixed**

- A run profile's `before` (the ASIO template's Client starts the Server
  first) now also applies to Start Debugging, not only to Run. The `before`
  program is started once: if it is still running from an earlier Run or
  debug session it is reused instead of started a second time (a second
  server could not bind the port).

## M7 — Polish

Themes, a live theme editor, keymaps, an accessibility and performance
audit, the installer with auto-update, and the user guide (ADR-014).

**Added**

- Themes: Solarized Dark and Light, Nord, Gruvbox Dark, Dracula, One Dark
  (style), Tokyo Night (style), generated from their published palettes
  (`scripts/build-themes.mjs`; colours below WCAG AA moved in lightness only,
  listed in `plugins/themes-core/THEMES.md`), and a hand-made High Contrast
  theme, next to the flagship Opcode Dark and Light. Every theme defines the
  assembly tokens and meets AA (unit test over all bundled themes).
- Windows high contrast switches to the High Contrast theme automatically
  (`workbench.autoHighContrast`).
- **Import Theme**: VS Code JSON themes (comments allowed) and TextMate
  `.tmTheme` files; missing roles come from the base theme, assembly roles
  from the closest syntax roles.
- **Theme Editor** (live): every token with a colour picker, applied
  everywhere as you change it, contrast ratio per text colour; **Export as
  theme plugin**.
- Keymaps: Opcode default, Visual Studio-style and VS Code-style presets
  (`keyboard.keymap`); **Keyboard Shortcuts** (Ctrl+K Ctrl+S) records keys and
  chords, warns about conflicts (including chord prefixes) before assigning,
  resets per command; your changes are `keyboard.bindings`.
- JetBrains Mono 2.304 bundled (OFL) and the default code font.
- Installer: NSIS per user (`npm run build`), with update signatures.
- Auto-update: `updates.endpoint` (empty = off), check at startup, **Check
  for Updates** downloads, verifies against Opcode's key and installs after
  confirmation; HTTPS only (plain HTTP on localhost for tests).
- Build summaries report `triggerToSpawnMs` (build request → first tool
  process).
- Docs: user guide, performance report, release procedure, ADR-014.

**Accessibility audit (axe-core, WCAG 2.1 A/AA)**

No serious or critical violations in ten views (welcome, editor and
explorer, settings, plugins, packages, Claude, theme editor, keyboard
shortcuts, new project, problems) with Opcode Dark, Opcode Light and High
Contrast. Fixed on the way: dock tabs no longer nest the close button inside
the tab (the tab role is on the label; Delete closes a focused tab), the
title bar search's accessible name matches its text, Opcode Light's accent
text reaches 4.5:1 on accent backgrounds.

**Performance audit** (`docs/PERF.md`): cold start median 547 ms (p95
736), keystroke p99 5.5 ms, 100k-line file 114 ms, idle RAM 139 MB, build
trigger → compiler 3.3 ms, plugin hot reload 14 ms max — all within budget.

**Auto-update, verified end to end** on this machine: an installed 0.1.0
found 0.1.1 on a local server, downloaded and verified it, installed it
passively and was replaced; then uninstalled cleanly
(`tests/e2e/update-install.mjs`).

**Tests:** 11 new E2E tests (M7: accessibility in three themes, every theme
applies, import + live edit + export, keymaps with a conflict, keyboard tab
close, update check/download/verify) and 3 performance tests; failure paths:
an invalid theme file, a conflicting shortcut, a tampered update signature,
a plain-HTTP update endpoint. Unit tests for theme import and keymaps.

**Notes**

- Decided Q36 (contrast is audited without Mica, which no checker can see);
  open Q37: Tauri's per-user installer uses `%LOCALAPPDATA%\Opcode`, which
  also holds Opcode's local data (safe, but should be separated before a
  public release).
- The installer is not Authenticode-signed yet (no certificate); SmartScreen
  warns on first run.

## M6 — Plugins & Claude

Plugin API v1 with the Plugin Manager, the IDE's MCP server, the Claude
panel, and the "build me a plugin" flow (ADR-013, ADR-004).

**Added**

- Plugin API **v1** (`@opcode/api`): `workspace` (files with `fs:project` /
  `fs:any`, open, save events), `build` (targets, run, finished events, PE
  info), `debug` (stack, registers, disassembly, stop events), `tasks`
  (`run` a program with `process:spawn`, `withProgress`), `network`
  (`fetch` over HTTPS through the IDE), `storage`, `toolchains`, `themes`,
  `templates`, `packages`; `ui` gained webview panels (sandboxed iframes),
  quick pick, input box and status bar items; `languages` gained
  diagnostics. Plugins can export `tests` that run inside the IDE. Plugins
  written for API 0.2 still load and are marked as deprecated.
- API reference generated from the typings (`docs/api/README.md`, checked
  by `npm run lint`) and the plugin guide (`docs/PLUGIN_GUIDE.md`).
- Plugin Manager: plugins grouped as needing approval / in development /
  installed / bundled; permission approval before first activation (grants
  per plugin and major version); enable, disable, uninstall, reload, log,
  run tests; activation and busy-time statistics; **Bisect Plugins**.
- `.opx` packages: zip of the plugin folder with an Ed25519 signature;
  install from a file, an https URL or a git repository; trusted publishers
  (`plugins.trustedPublishers`) show as verified, unsigned packages ask
  first, packages changed after signing are refused.
  `opcode.exe --new-plugin-key` and `opcode.exe --pack-plugin` create keys
  and packages.
- The IDE's MCP server (`opcode.exe --mcp`, a per-session named pipe, only
  while Claude runs): `list_commands`, `run_command`, `get_diagnostics`,
  `get_build_log`, `read_open_editors`, `get_selection`, `get_debug_state`,
  `plugin_scaffold`, `plugin_validate`, `plugin_load`, `plugin_reload`,
  `plugin_unload`, `plugin_logs`, `run_plugin_tests`, and `approve` (Claude
  Code's permission prompts). Tools that change something ask first: Allow
  / Allow for this session / Deny.
- Claude panel: the user's own Claude Code in headless streaming mode
  (never its credentials), live transcript with tool calls and approvals,
  follow-up messages, stop; install and sign-in through a terminal;
  context actions: Ask Claude about this selection / compiler error /
  crash (registers + disassembly), Explain this instruction sequence,
  Convert NASM ⇄ GAS.
- **New Plugin with Claude:** a prompt dialog with examples and
  contribution types; a workspace in `plugins-dev` with the scaffold,
  typings, guide, three reference plugins and `CLAUDE.md`; Claude builds,
  validates, hot-loads and tests the plugin through MCP; the Files tab
  shows the diff against the scaffold; Keep / Revise / Discard.
- Settings `claude.path`, `claude.model`, `plugins.trustedPublishers`,
  `plugins.disabled`.

**Acceptance: "build me a plugin" for the three test plugins of spec §10**

With the real Claude Code (Opus 5.5), through the UI
(`tests/e2e/m6-real.test.mjs`): each request built, validated, loaded
and tested through Opcode's MCP tools, then kept.

| Request (spec §10)                                              | Time    | Cost  | Result                                                                                                                                                         |
| --------------------------------------------------------------- | ------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| x64 calling-convention cheat-sheet panel                        | 8.1 min | $2.19 | webview panel following the cursor (Win64 and System V, C/C++ parameters, assembly register use and unsaved callee-saved registers); 8/8 self-tests pass       |
| 6502 language with ca65/ACME highlighting and a cc65 build task | 2.7 min | $0.93 | two languages with Monarch grammars, docs for all 56 NMOS opcodes, build task through `tasks.run` (`process:spawn`, approved mid-session); 7/7 self-tests pass |
| PE imports of the current build output                          | 1.2 min | $0.55 | webview panel fed by `build.getPeInfo`, refreshed on every build; 5/5 self-tests pass                                                                          |

Claude's own permission prompts were answered in the panel: read/edit
tools allowed, one Bash command denied; Claude continued without it.

**Tests:** 9 new E2E tests (M6) driven by a scripted Claude Code
(`tests/e2e/fake-claude.mjs`, same stream-json protocol, real MCP tools)
that builds working versions of all three test plugins — the PE imports
panel shows the imports of a real build, the cheat sheet follows the
cursor, the 6502 plugin asks for `process:spawn` mid-session and builds
with cc65 — plus failure paths: a package changed after signing, a broken
plugin fixed after `plugin_validate`, a denied tool, Claude Code missing.
The real Claude Code run is `tests/e2e/m6-real.test.mjs`
(`OPCODE_E2E_REAL_CLAUDE=1`). Unit tests for signatures and packaging, MCP
tools, manifest compatibility and the reference plugins.

**Found during M6**

- A webview page can post before its iframe's load event: the host now
  identifies the sender from the DOM at message time.
- Claude Code's working folder is the plugin workspace; Keep and Discard end
  the session before moving the folder (Windows keeps a process's current
  folder open).
- cc65's `cl65` picks tools by file extension and rejects `.s65`; the 6502
  test plugin runs `ca65` and `ld65` directly.
- Decided (rule 7, ADR-013): per-plugin memory is not measurable in WebView2;
  the Plugin Manager shows busy time instead. Native sidecar plugins are
  deferred until a plugin needs one (`tasks.run` covers native tools).

## M5 — Packages

One package panel for MSYS2 (primary) and vcpkg (secondary), the essentials
on project creation, and an assembly package registry (ADR-012).

**Added**

- `opcode-pkg`: pacman search/info/file lists, CMake usage from a package's
  installed files (config packages and their imported targets, pkg-config,
  header-only), the vcpkg port index and `usage` files, `vcpkg.json` edits,
  a CMakeLists editor (`find_package` after `project()`/the last
  `find_package`, a `# <name> (added by Opcode)` block after the target) with
  unified diffs, and the asm registry (SHA-256-checked installs, GitHub
  search).
- Packages panel (activity bar): one search over MSYS2 and vcpkg with
  version, source, license, dependencies and install size; **Add** installs
  the MSYS2 package (M2 installer) and shows the `CMakeLists.txt` and
  `vcpkg.json` changes in **Review Changes** before anything is written.
  Apply refuses when a file changed since the preview.
- Dependencies recorded in `opcode.project.json` (`dependencies`, MSYS2
  packages as `{prefix}-…` patterns so x64 and x86 restore alike;
  `asmPackages`); **Restore Project Packages** installs what is missing.
- vcpkg on demand (**Install vcpkg**: clone + bootstrap into
  `%LOCALAPPDATA%\Opcode\vcpkg`); projects with a `vcpkg.json` configure in
  manifest mode with vcpkg's toolchain chain-loading Opcode's and the
  `x64-mingw-dynamic`/`x86-mingw-dynamic` triplet (`packages.vcpkgLinkage`
  for static). Adding or removing vcpkg reconfigures from scratch.
- Essentials (`plugins/packages-essentials`, `contributes.packages`): Boost,
  ASIO, fmt, spdlog, nlohmann/json, Catch2, GoogleTest, CLI11, range-v3,
  Abseil, OpenSSL, zlib, SQLite, libcurl, Dear ImGui, SDL2, GLFW, GLM, stb,
  Eigen, magic_enum, cpp-httplib, protobuf and gRPC (marked large). New
  Project suggests them by project kind (opt-in checkboxes); the chosen ones
  are installed and wired in with one review.
- Include Paths & Libraries view: per target, the include folders, defines
  and link items from CMake's File API, each labelled CMake, MSYS2, vcpkg,
  toolchain, asm package or manual; "Add include folder…" and "Add
  library…" write CMake through the same review.
- Assembly registry (`registry/`): `opcode-nasm-win64` (NASM `FUNC`/
  `PUSH_NONVOL`/`ALLOC_STACK`/`EPILOGUE`/`ENDFUNC` that emit `.pdata`/
  `.xdata` unwind data), `opcode-gas-win64` (the same for GNU as with
  `.seh_*` directives, Intel and AT&T, plus Win32 constants usable in `.S`
  files), and NASMX (BSD-2-Clause, pinned commit and SHA-256). Installed
  into `%LOCALAPPDATA%\Opcode\asm-packages`, wired into CMake through a
  checked-in `cmake/OpcodeAsmPackages.cmake`. More registries via
  `packages.asmRegistries`.
- Search GitHub (Assembly tab): repositories with stars, license and last
  push, marked unvetted; repositories without a license cannot be added.
- Settings `packages.vcpkgRoot`, `packages.vcpkgLinkage`,
  `packages.asmRegistries`; commands Show Packages, Restore Project
  Packages, Show Include Paths & Libraries, Install vcpkg.

**Acceptance**

| Check                                                   | Result                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One-click Boost + ASIO in a new project builds and runs | New Project with Boost and ASIO ticked → one review → an `asio::steady_timer` + `boost::algorithm` program builds and prints `asio+boost HELLO`                     |
| MSYS2 search → install → CMake → build                  | `nlohmann json` found, details (MIT), installed with pacman, `find_package(nlohmann_json CONFIG REQUIRED)` + `nlohmann_json::nlohmann_json` reviewed, built and run |
| vcpkg port                                              | magic_enum (not in MSYS2) added to `vcpkg.json`, built by vcpkg during configure (`x64-mingw-dynamic`), program runs                                                |
| Installing a macro package wires includes automatically | `opcode-nasm-win64`, NASMX and `opcode-gas-win64` added to NASM/GAS projects; the programs build and run without touching include paths                             |
| Every registry entry assembles and links with GCC/ld    | `cargo test -p opcode-pkg --test registry -- --ignored`: 3/3 install, assemble, link, run; a C++ exception unwinds through both macro packages' functions           |
| Failure paths                                           | a CMakeLists.txt edited after the preview is not overwritten; a registry download with a wrong SHA-256 installs nothing                                             |

**Tests:** 11 new E2E tests (M5), the registry acceptance test (opt-in) and
an always-on check that the bundled index's hashes match the repository,
unit tests for parsing, CMake edits, diffs and vcpkg arguments.

**Notes**

- `.gitattributes` keeps `registry/packages/**` byte-exact (their SHA-256s
  are in the index; regenerate with `python registry/build-index.py`).
- Decided: Q33 (MSYS2 primary, vcpkg for what it lacks and for pinned
  versions), Q34 (anonymous GitHub search, unvetted results), Q35 (essentials
  ticked in New Project, one review after Create).

## M4 — Debugging

GDB in DAP mode behind a proxy that fills its gaps (ADR-002), for C, C++,
NASM and GAS alike.

**Added**

- `opcode-dap`: debug sessions with the validated toolchain's GDB; launch
  from the run profile or attach to a process; `opcode/*` requests through
  `evaluate` and a GDB Python helper: registers (groups, RFLAGS per flag,
  SIMD lanes), what changed since the last stop and a 64-step history,
  register edits, the annotated raw stack, unwind coverage (`.pdata`) per
  frame, memory region info, set next statement, run to line, data
  breakpoints, thread scheduler locking, Just My Code.
- Breakpoints in the editor gutter for every language (F9): conditions, hit
  counts, logpoints; function and instruction breakpoints; C++ exception
  breakpoints (throw/catch); data breakpoints. Kept per workspace, applied
  live during a session, unbound ones marked as such.
- The execution line, frame lines and hover evaluation in the editor (in
  assembly files, hovering a register shows its value).
- Debug toolbar in the title bar; F5 start/continue, Shift+F5 stop,
  Ctrl+Shift+F5 restart, F6 pause, F10/F11/Shift+F11 step over/into/out,
  Ctrl+Alt+I step by instruction, Ctrl+F10 run to cursor, Ctrl+Shift+F10 set
  next statement.
- Run & Debug panel: call stack (thread picker, freeze other threads, warning
  on frames without unwind data), variables and registers scopes, watch
  expressions, breakpoints, modules (with their PE sections and symbol
  status: debug info, exports only, or none).
- Registers view (changed values highlighted, editable, lanes as i8…f64 or
  hex, step history labelled "not reverse debugging"), Disassembly view
  (source interleaved, symbols, jump arrows, breakpoints on any instruction,
  Intel/AT&T, set next statement here), Memory view (hex + ASCII, eight
  formats, go to expression, follow pointer, edit, region info, changes
  highlighted), Raw Stack view (return addresses, shadow space, saved
  registers), Debug Console (program output and a GDB command line).
- Settings `debug.justMyCode`, `debug.externalConsole`,
  `debug.disassemblyFlavor`.

**Acceptance: the mixed C++/NASM/GAS template**

| Check                                                   | Result                                                                                                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Step by source line from C++ into NASM and GAS and back | F11 from `main.cpp:18` lands in `sum.asm` (`map_sum_nasm`); Shift+F11 returns to `main.cpp`; a breakpoint in `dot.S` stops in `dot_i32_gas`, F10 steps `dot.S` lines |
| Step by instruction, watch registers change             | `push rbx` highlights `rsp` and `rip`; RFLAGS and `xmm0` lanes shown                                                                                                 |
| Edit memory and registers                               | `rax` set to 0x4242; bytes written on the stack and shown in the Memory view                                                                                         |
| Correct call stack inside assembly functions            | `map_sum_nasm` ← `main`, `dot_i32_gas` ← `main`; a C++ exception thrown through NASM: `__cxa_throw` ← `throw_on_seven` ← … ← `map_sum_nasm` ← `main`                 |
| Failure paths                                           | a breakpoint on a line without code is shown unbound; debugging x86 without a validated MINGW32 toolchain says what to do                                            |

**Tests:** opt-in GDB session test (`cargo test -p opcode-dap --test
gdb_session -- --ignored`), 10 new E2E tests (M4), unit tests for parsing
and snapshots.

**Found during M4 (GDB 17/18 DAP on Windows; details in ADR-002)**

- `launch`'s `env` replaces the whole environment: the program then cannot
  find the MinGW DLLs. Variables now go into GDB's environment.
- `disassemble` ignores negative instruction offsets; the view disassembles
  from the function's start.
- A breakpoint on line 17 of a statement spanning lines 17–18 binds after the
  call on line 18 (GCC evaluates the arguments first): the template's
  examples break on line 18.
- Stepping into a C++ call first enters `std::vector` accessors: "Just My
  Code" (on by default) steps over the toolchain's headers and runtime.
- Decided: no minidump loading (GDB on Windows cannot read them, Q30); the
  Debug Console stays the default for program output, with an external
  console setting for interactive programs (Q31); module symbol status comes
  from `info sharedlibrary` (Q32).

## NASM source-level debug info (ADR-010)

Decision on Q23: Opcode generates the DWARF that NASM cannot emit for Windows.

**Added**

- `opcode-nasm-dwarf`: reads NASM's CodeView line tables (`-g -F cv8`, exact
  for `%include` files and macro expansions) and writes DWARF 4 into the same
  COFF object (x64 and x86): line program, a compile unit, and a function per
  code label (NASM's local labels stay in their function). The CodeView
  sections are dropped at link time; running it twice changes nothing.
- Builds use it automatically: CMake projects in Debug and RelWithDebInfo
  (through the generated toolchain file) and quick NASM builds run
  `opcode.exe --nasm-dwarf` after NASM. Release builds and builds outside
  Opcode are unchanged.
- NASM `%include` now resolves next to the source in quick builds and NASM
  templates (NASM itself searches the build folder).

**Verified:** GDB stops on NASM lines, steps into NASM functions, through
`%include`d macros and back, and shows correct backtraces, on x64 and x86;
in the mixed C++/NASM/GAS template GDB steps from C++ into NASM and `finish`
returns to C++. Every NASM template built in Debug carries the debug info.

## M3 — Build & run

CMake/Ninja project model with presets, problem matchers, a structured build
log, run profiles, assembly/preprocessed/object views, and 21 project
templates (ADR-011).

**Added**

- `opcode-build`: projects are CMake folders, Makefile folders or single
  files (quick projects); `opcode.project.json` holds IDE-only metadata (run
  profiles, GAS syntax). Generated `CMakePresets.json` (`x64-debug` …
  `x86-minsizerel`) contains no machine paths; Opcode adds a generated
  toolchain file from the toolchain plugins' declarative `cmake` variables.
  Targets and executables come from the CMake File API.
- Build commands on the Command Bus: Configure, Configure (Fresh), Build,
  Rebuild, Clean, Build Current File Only, Stop, Run, Run Without Building,
  Select Run Profile (Ctrl+Shift+B, F7, Ctrl+F7, Ctrl+F5, Ctrl+Break). The
  title-bar configuration × architecture selector drives them; changing the
  compiler triggers a fresh configure automatically.
- Problem matchers are plugin contributions (GCC, GNU as, ld, NASM, CMake):
  Problems panel, squiggles, and build-log lines that open the file at the
  line. Build log with collapsible per-target sections, a status, Cancel
  (kills the whole cmake → ninja → gcc tree) and a "Slowest files" view from
  `.ninja_log`.
- Runs start in the integrated terminal with the toolchain environment, so
  MinGW runtime DLLs resolve; profiles can start another profile first (a
  server before its client). Single files (C, C++, GAS, NASM) build and run
  without a project, using the plugins' `defaultFlags`.
- View Assembly Output (Intel/AT&T) with the file's real compile flags and
  GCC's interleaved source lines: the source cursor highlights the matching
  instructions, double-clicking an instruction jumps to its source line, debug
  directives can be hidden, and **Save as GAS file** turns the output into an
  editable `.s`. View Preprocessed Output; View Object/PE Info (headers,
  sections, imports, exports, symbols via objdump/nm).
- New Project (Ctrl+Shift+N): template gallery with parameters; templates
  name the MSYS2 packages they need and the page installs missing ones through
  the M2 installer. Templates are plugin contributions rendered by the core.
- 21 templates. C/C++: console C, console C++23, Win32 GUI C and C++ (windres
  resources, manifest, per-monitor DPI, dark title bar), Windows service,
  DLL + test app (`__declspec` or `.def`), static library + GoogleTest/Catch2,
  COM in-process server, Direct3D 11 starter, SDL2 + Dear ImGui, ASIO echo
  server/client (Boost.Asio or standalone, C++20 coroutines), CLI11 + fmt +
  spdlog. Assembly: NASM x64 console, GAS x64 console (Intel/AT&T, `.seh_*`),
  GAS x86 and NASM x86 consoles, NASM x64 and GAS x64 Win32 GUI apps, mixed
  C++ + NASM + GAS (Win64 ABI with unit tests, including a C++ exception
  thrown through hand-written NASM unwind data), inline-assembly playground,
  SIMD lab (SSE/AVX vs C, benchmark).
- `toolchains.json` v2: one validated environment per architecture (Q24); the
  architecture selector picks it for builds, runs, the MSYS2 shell and
  language servers. x86 probes (GAS and NASM, cdecl) for MINGW32.
- clangd follows the active configuration (`build/compile_commands.json`) and
  restarts when it changes.

**Acceptance (this machine)**

| Check                                                                  | Result                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every non-optional template builds and runs, x64 and x86 where offered | **36/36** template × architecture × parameter variants (`cargo test -p opcode-build --test templates -- --ignored`): console output checked, GUI programs open their window(s) and exit cleanly when closed, server + client exchange data, unit tests pass                  |
| UI path (E2E)                                                          | New Project → build (sections, timings, Build File) → run in terminal → compile error in Problems with click-to-line → Intel/AT&T view and Save as GAS (the saved file assembles and runs) → preprocessed/PE info → x86 build (PE32) → quick NASM project → Makefile project |
| Cold start < 800 ms                                                    | median **476 ms**, p95 749 ms (release, 10 runs)                                                                                                                                                                                                                             |

**Tests:** 73 Rust (+2 opt-in real-machine tests: toolchain probes, all
templates), 87 unit, 23 Pester, 33 E2E (M0–M3).

**Found / decided during M3**

- `std::print` needs `libstdc++exp` on MinGW-w64 (GCC 16 still); the C++23
  template links it.
- CMake 4 writes `compile_commands.json` `output` as absolute paths; Ninja's
  targets and `.ninja_log` are relative to the build folder.
- `winuser.rh` constants carry C suffixes (`0x00C00000L`) that GNU as rejects;
  the GAS GUI template uses its own preprocessor header.
- ConPTY delivers a program's last output after the process exit is reported;
  the terminal now waits for output to settle before printing the exit code.
- A target with both GAS and NASM sources needs an explicit linker language.
- Deferred: optional templates (Q26), x86 for package-based templates (Q27),
  Dear ImGui is fetched at configure time (Q28), service attach profile (Q29).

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
