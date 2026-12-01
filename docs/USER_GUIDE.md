# Opcode user guide

> **Deutsch:** [Benutzerhandbuch](USER_GUIDE.de.md)

Opcode is a Windows IDE for C, C++ and x86/x86-64 assembly (NASM and GAS)
on the GNU toolchain (GCC/MinGW-w64, GDB, binutils, NASM, CMake). This guide
walks through everyday use with screenshots of the real application;
[`PLUGIN_GUIDE.md`](PLUGIN_GUIDE.md) covers writing plugins.

The screenshots follow one example project from start to finish: the
**Mixed C++ + Assembly** template, a C++ program that calls functions written
in NASM and GAS. They were taken with `node tests/e2e/screenshots.mjs`,
which drives the app exactly like the end-to-end tests do, so they can be
retaken after every UI change.

**Contents**

1. [The window at a glance](#1-the-window-at-a-glance)
2. [Install and first start](#2-install-and-first-start)
3. [Commands and the command palette](#3-commands-and-the-command-palette)
4. [Projects](#4-projects)
5. [Editing](#5-editing)
6. [Build and run](#6-build-and-run)
7. [Inspecting the output](#7-inspecting-the-output)
8. [Debugging](#8-debugging)
9. [Packages](#9-packages)
10. [Claude](#10-claude)
11. [Plugins](#11-plugins)
12. [Appearance and accessibility](#12-appearance-and-accessibility)
13. [Keyboard shortcuts](#13-keyboard-shortcuts)
14. [Settings](#14-settings)
15. [Updates](#15-updates)
16. [Where things are](#16-where-things-are)
17. [Troubleshooting](#17-troubleshooting)
18. [What Opcode sends over the network](#18-what-opcode-sends-over-the-network)

---

## 1. The window at a glance

![The Opcode window with a project open](images/build-log.png)

| Area                    | What it holds                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Title bar**           | The search box in the middle opens the command palette. On the right: the **configuration** (Debug, Release, RelWithDebInfo, MinSizeRel) and the **architecture** (x64, x86), then the window buttons.                                                                                                                                                                                           |
| **Debug toolbar**       | Under the title bar: run profile, program arguments, start, run, pause, stop, restart, stepping and the debug windows. See [Debugging](#8-debugging).                                                                                                                                                                                                                                            |
| **Activity bar** (left) | One icon per side panel: Explorer, Search, Packages, Claude, Plugins. Clicking the active icon again hides the side bar. The icon at the bottom opens the settings.                                                                                                                                                                                                                              |
| **Side bar**            | The panel picked in the activity bar. Its tabs can be dragged anywhere.                                                                                                                                                                                                                                                                                                                          |
| **Editor area**         | Source files and views (assembly output, object info, settings, …) as tabs.                                                                                                                                                                                                                                                                                                                      |
| **Bottom panel**        | Build log, Output, Debug Console, Problems, Terminal, Memory, Variables, Watch.                                                                                                                                                                                                                                                                                                                  |
| **Secondary side bar**  | On the right, when something is placed there: Instruction Docs, Call Stack, Breakpoints, Modules, Registers, Raw Stack, Claude.                                                                                                                                                                                                                                                                  |
| **Status bar**          | From the left: toolchain status (here _UCRT64 · GCC 16.1.0_; click to open Toolchain Setup), the **run profile** (_Demo_, what Ctrl+F5 runs), the last build result (click for the log), errors and warnings, the language servers (asm-lsp, clangd; green means running). On the right: cursor position, encoding, line endings, language mode, active/total code plugins and the colour theme. |

Every panel tab can be dragged to another dock area (left, right, bottom or
between editors). **Reset Layout** puts everything back.

## 2. Install and first start

Run `Opcode_<version>_x64-setup.exe`. It installs for your user only (no
administrator rights) and adds a Start menu entry. Windows may warn that the
installer is from an unknown publisher until Opcode ships with a code-signing
certificate.

### Toolchain Setup

On first start, **Toolchain Setup** opens. Opcode compiles nothing itself; it
uses the GNU tools, and Setup finds them, installs what is missing and checks
that they really work.

![Toolchain Setup: detected environments and tools](images/setup-detect.png)

**Step 1, Environment.** Opcode looks for MSYS2 (UCRT64 for x64, MINGW32 for
x86) and standalone MinGW-w64 folders and lists each environment it finds,
with how many of the ten tools it contains. _Complete_ means everything is
there; _4 missing_ means some tools must be installed or pointed to.
Choose the environment to use (here MSYS2 UCRT64 in `C:\msys64`).

- **Detect again** searches again, for example after you installed something
  by hand.
- **I have it, point to it…** chooses a tool or folder that Opcode did not
  find on its own.
- **Also 32-bit** adds the MINGW32 environment for x86 programs (installed on
  demand).
- **New GAS files use** sets the syntax for new GAS files: Intel or AT&T.

**Step 2, Tools.** For every tool (CMake, Ninja, GCC, G++, GDB, GNU as/ld,
NASM, clangd, asm-lsp, GNU make) you see its version and path. Missing tools
can be installed from the official sources (MSYS2's package repositories, or
winget), pointed to by hand, or skipped if they are optional.

**Step 3, Validate.** **Validate** builds, runs and debugs small programs in
a scratch folder: a CMake + Ninja project, C, C++, NASM (win64), GAS in Intel
and AT&T syntax, a GDB breakpoint and the GDB Debug Adapter Protocol
handshake. Each check shows how long it took.

![Toolchain Setup: every validation check passed](images/setup-validated.png)

Only when every check passes (or the tool was skipped) is the toolchain
saved as **Ready**, and the status bar turns green. When a check fails,
Setup shows the exact command that failed, its output and a fix: install
the tool, point to it, or detect again.

Setup can be reopened any time with **Set Up Toolchains…** or by clicking
the toolchain item in the status bar. The installers also run by hand, for
offline machines:
`powershell -ExecutionPolicy Bypass -File scripts\Install-Toolchains.ps1`.

### The Welcome page

![The Welcome page](images/welcome.png)

The Welcome page lists the usual first steps (open a folder or a file, create
a project, set up toolchains) and where to go next (all commands, colour
theme, settings, keyboard shortcuts, plugins, Claude), each with its
shortcut. **Welcome** (Help) brings it back.

## 3. Commands and the command palette

Everything Opcode can do is a **command**: menu items, buttons, plugin
features. Press **Ctrl+Shift+P** (or click the search box in the title bar)
and type a few letters of what you want.

![The command palette filtered to "build"](images/palette.png)

The palette matches words in any order and initials (`vao` finds _View
Assembly Output_). Each entry shows its category in colour, its shortcut on
the right and, where useful, a short description. **Enter** runs the
highlighted command; **Esc** closes the palette. Every command in this guide
can be found there by its name.

The same box answers questions that commands ask (pick a file, type a name):
the prompt is then shown at the top.

## 4. Projects

### New Project

**New Project** (Ctrl+Shift+N) shows the templates in two groups.

![New Project with the Assembly templates](images/new-project.png)

- **C/C++**: console C and C++, Win32 GUI, DLL, static library with tests,
  Windows service, COM server, Direct3D 11, SDL2 + Dear ImGui, ASIO echo
  server.
- **Assembly**: NASM and GAS console programs (x64 and 32-bit), NASM and GAS
  Win32 GUI programs, the **Mixed C++ + Assembly** sample used in this guide,
  a GCC inline-assembly playground and a SIMD lab (C reference versus
  hand-written SSE/AVX).

Each card shows the architectures it supports (`x64`, `x86`). Pick one, then
enter a project name and the folder it goes into. For C/C++ projects you can
also tick **libraries** to add right away (Boost, ASIO, fmt,
nlohmann/json, Catch2, …, suggested by project kind); they are installed
after **Create** and their CMake changes are shown once for review.

Every project is an ordinary CMake project with `CMakePresets.json`, run
profiles and a README, so it also builds in any other CMake tool. Opcode
keeps its own project information in `opcode.project.json`.

### Opening existing code

- **Open Folder** (Ctrl+K Ctrl+O): CMake folders, Makefile folders, or any
  folder.
- **Open File** (Ctrl+O): a single `.c`, `.cpp`, `.asm` or `.S` file builds
  on its own, without a project.
- The **architecture** (x64/x86) and **configuration** (Debug, Release,
  RelWithDebInfo, MinSizeRel) are chosen in the title bar. They apply to
  builds, runs, debugging, the MSYS2 shell and the language servers.

## 5. Editing

### C and C++

Completion, diagnostics, go to definition, find references, rename and
formatting come from **clangd**. Opcode configures it from the build
(`compile_commands.json`), so it sees the same include paths and defines as
the compiler. Until the first build, clangd guesses, and some includes may
be marked as missing.

### Assembly

NASM and GAS (Intel and AT&T) are coloured by meaning: instruction family
(data movement, arithmetic, control flow, SIMD, …), register class,
directives, labels, immediates and memory operands. **asm-lsp** adds go to
definition, references and document symbols for labels and macros.

![Instruction Docs next to a NASM file](images/asm-docs.png)

The **Instruction Docs** pane (Ctrl+K Ctrl+I) follows the cursor. For the
instruction under it, it shows:

- the name, category and ISA extension, and a short description;
- every **form** (operand combinations), including APX forms where they
  exist;
- the **flags** it reads and writes;
- the **requirements**: ISA sets and the CPUID bits to check;
- **This line in AT&T syntax** (or Intel, in an AT&T file).

The data comes from Intel's XED tables (Apache-2.0); the descriptions are
Opcode's own. Latency and throughput tables are not bundled (their only
open source has no license); the pane links to uops.info instead.

![Hover on an instruction](images/asm-hover.png)

Hovering an instruction with the mouse shows the same information in
short, with the line translated to the other syntax. Aliases are resolved:
`jne` shows `jnz`.

**Convert GAS File (Intel ↔ AT&T)** rewrites a whole GAS file in the other
syntax; **Convert Selection (Intel ↔ AT&T)** converts only the selected lines.

### Finding things

- **Go to File** (Ctrl+P): fuzzy search over the folder's files.
- **Search** (Ctrl+Shift+F): text, whole words or regular expressions, with
  include and exclude patterns. It respects `.gitignore`. Results are grouped
  by file; click one to jump there.
- Symbols in the current file: Ctrl+Shift+O. Go to a line: click the
  cursor position (_Ln 16, Col 1_) in the status bar.

![Search results for "rsp" and a program run in the terminal](images/terminal.png)

### Terminal

**Terminal** (Ctrl+\`) opens PowerShell in the project folder; **New
Terminal** (Ctrl+Shift+\`) adds another one. **Open MSYS2 Shell** opens a
shell in the validated toolchain environment (its tools first on PATH, other
compilers' variables removed). The plain terminal keeps your own
environment.

## 6. Build and run

| Action                  | Default shortcut |
| ----------------------- | ---------------- |
| Build                   | Ctrl+Shift+B, F7 |
| Build current file only | Ctrl+F7          |
| Rebuild                 | Ctrl+Alt+F7      |
| Run without debugging   | Ctrl+F5          |
| Cancel the build        | Ctrl+Break       |

A build configures CMake when needed (with the preset for the chosen
architecture and configuration), then builds with Ninja. A single file
without a project is compiled directly.

### Build log

The **Build** panel shows the last build, grouped by step: _Configure_,
_Build_ and one section per target. Every section can be collapsed. The
first line of each step is the exact command that ran, so you can repeat it
in a shell. Every compiler error and warning is a link to its line. The
header shows the result and duration (_Succeeded in 2.6 s_); **Slowest
files** lists the files that took longest to compile.

### Problems

![A compile error in Problems and in the editor](images/problems.png)

Compiler errors and clangd's diagnostics also appear in **Problems**
(Ctrl+Shift+M), grouped by file, with their source (_clang_, _gcc_) and
position. They are underlined in the editor and marked in the scroll bar.
Diagnostics with a quick fix say _fix available_: press Ctrl+. on the line.

### Running

**Run profiles** (status bar) choose what Ctrl+F5 runs: the program, its
tests, or another target, with arguments and working folder. Programs run in
the terminal with the toolchain's DLLs on PATH, so they start without
copying runtime DLLs next to them. The terminal tab is named after the
profile and shows the exit code at the end.

A profile can name another profile to start first with `"before"`, as the
ASIO Echo template's **Client** does with the **Server**. Run and Start
Debugging both start the server in its own terminal, then the client. If the
server is still running from an earlier start, it is not started again.

## 7. Inspecting the output

### Assembly output

![Assembly output of main.cpp](images/assembly-output.png)

**View Assembly Output** compiles the current C or C++ file with the same
flags as the build (`-S -fverbose-asm`) and shows the result next to the
source. The line above the listing is the exact compiler command.

- **Intel / AT&T** switches the syntax.
- **Hide debug directives** hides `.loc`, `.cfi_*`, debug labels and the
  DWARF sections (the `.seh_*` unwind directives stay, they matter on
  Windows).
- Comments map each block back to your source lines.
- **Refresh** compiles again after you change the file.
- **Save as GAS file…** saves the listing as a `.S` file you can assemble
  and change.

**View Preprocessed Output** shows the file after the preprocessor (all
includes and macros expanded).

### Object/PE info

![Object info: the sections of the built program](images/object-info.png)

**View Object/PE Info** opens any built `.exe`, `.dll` or `.o` (with several
outputs it asks which). Tabs:

- **Headers**: machine, subsystem, entry point, image base, DLL
  characteristics, timestamps.
- **Sections**: name, size, virtual address, file offset and flags of every
  section (`.text`, `.data`, `.pdata`/`.xdata` with the unwind data, the
  DWARF `.debug_*` sections, …).
- **Imports** grouped by DLL, **Exports**, and **Symbols**.

The **Filter** box narrows any tab.

## 8. Debugging

F5 builds the project and starts it under GDB. Breakpoints (F9) work in C,
C++, NASM and GAS sources; NASM gets source-level debug information from
Opcode (NASM itself cannot write DWARF for Windows).

| Action                 | Shortcut                              |
| ---------------------- | ------------------------------------- |
| Continue / start       | F5                                    |
| Step over / into / out | F10 / F11 / Shift+F11                 |
| Step by instruction    | Ctrl+Alt+I (or **asm**), then F10/F11 |
| Run to cursor          | Ctrl+F10                              |
| Set next statement     | Ctrl+Shift+F10                        |
| Pause / stop / restart | F6 / Shift+F5 / Ctrl+Shift+F5         |

### The debug toolbar

![The debug toolbar while the program is paused](images/debug-toolbar.png)

Everything for running and debugging sits in the toolbar under the title
bar, from the left:

| Control                                    | What it does                                                                                                                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Run profile** (_Demo_)                   | Which program Start and Run launch (**Select Run Profile**).                                                                                                                                                    |
| **Program arguments**                      | The command line for the program, for example `--count 10 "my file.txt"`: spaces separate arguments, double quotes keep spaces inside one. Empty uses the run profile's arguments (shown greyed out as a hint). |
| **Start** / **Continue** (F5)              | Builds and starts under GDB; while paused, continues.                                                                                                                                                           |
| **▾** next to it                           | Start Debugging, Start and Stop at main, Run Without Debugging, Attach to Process….                                                                                                                             |
| **Run without debugging** (Ctrl+F5)        | Builds and runs the program in a terminal, with the same arguments.                                                                                                                                             |
| **Pause**, **Stop**, **Restart**           | Pause a running program; end the session; stop and start again (with the current arguments).                                                                                                                    |
| **Step Over**, **Step Into**, **Step Out** | One line (or one instruction) at a time.                                                                                                                                                                        |
| **Run to Cursor**                          | Runs to the line the editor cursor is on.                                                                                                                                                                       |
| **asm**                                    | Step by instruction instead of by line (it opens the Disassembly).                                                                                                                                              |
| **Windows**                                | Opens the debug windows: Call Stack, Variables, Watch, Breakpoints, Registers, Disassembly, Memory, Raw Stack, Modules, Debug Console.                                                                          |
| State (right)                              | _Not debugging_, _Running_ or _Paused (breakpoint)_; hover it for the reason of an exception.                                                                                                                   |

Buttons that do nothing in the current state are dimmed. Hover a button for
its name and shortcut. The arguments are remembered per project and run
profile; they take effect the next time the program starts, and the Debug
Console prints them (_Arguments: --count 10_). **Set Program Arguments…** in
the command palette does the same as the box.

### Stopped at a breakpoint

![Stopped at a breakpoint in main.cpp](images/debug-stopped.png)

When the program stops, the current line is highlighted with an arrow in the
margin. The first stop opens **Call Stack** (right) and **Variables**
(bottom); afterwards Opcode leaves the layout as you arranged it. Every debug
window is an ordinary panel: drag its tab to another place, and it stays
there.

- **Call Stack**: the frames of the selected thread; click one to see its
  source and variables. With more than one thread, pick the thread, and
  **Freeze other threads** keeps the others stopped while you step.
- **Variables**: locals and registers of the selected frame.
- **Watch**: expressions evaluated at every stop (**+ Add expression**).
- **Breakpoints**: every breakpoint with an on/off box. The **≡** button next
  to a breakpoint gives it a **condition** (`i == 7`), a **hit count** or a
  **log message** (a logpoint prints instead of stopping). **C++
  exceptions: when thrown / when caught** stop on exceptions. **+ Function**
  and **+ Data breakpoint** stop at a function by name or when a memory
  location changes. A breakpoint that cannot be placed (no code on that
  line) is shown hollow with the reason. This window also works when you
  are not debugging.
- **Modules**: loaded DLLs with their debug-symbol status.

The **Debug Console** shows the program's output and takes GDB commands at
the `(gdb)` prompt, for example `print values[0]` or `x/8gx $rsp`.

### Stepping into assembly and registers

![Stepping by instruction in sum.asm, with the registers](images/debug-registers.png)

**Step Into** (F11) on a call to an assembly function goes into the NASM or
GAS source, and the call stack stays correct (_map_sum_nasm_ above _main_),
thanks to the unwind data the templates include. Turn on **step by
instruction** (Ctrl+Alt+I or the **asm** button) and F10/F11 step one machine
instruction at a time.

The **Registers** view (**Show Registers**) lists the general-purpose,
segment, x87/FPU and SIMD registers. Registers that changed in the last step
are highlighted (here `rsp` and `rip` after a `push`). **eflags** is decoded
into its flags; the set ones are highlighted. **SIMD lanes** shows XMM/YMM/ZMM
registers split into lanes of the chosen type (i8 … i64, f32, f64).
**Step history** keeps the values of the previous steps. Double-click a
value to change it.

### Disassembly

![Disassembly with interleaved source](images/debug-disassembly.png)

**Show Disassembly** shows the machine code around the current instruction
with the source lines interleaved (_sum.asm:34_). Each row has the address,
the instruction bytes and the instruction; the current one is marked with
the arrow. Lines on the left show jumps and their targets. **Intel / AT&T**
switches the syntax; **Step by instruction** is the same switch as in the
toolbar. Click in the margin to set a breakpoint on an instruction.

### Memory

![The Memory view at rsp](images/debug-memory.png)

**Memory** shows the memory at an address or expression (`$rsp`,
`&values[0]`, a number). Choose the format (hex bytes, hex 16/32/64-bit,
signed or unsigned 32-bit, float, double; the ASCII column is always
shown), page with the arrows, and see which region the address is in
(_thread stack_, a module's section, heap).
Double-click a cell to edit it; the change is written to the program
immediately.

### Raw stack

![The raw stack annotated per frame](images/debug-raw-stack.png)

**Raw Stack** shows the stack as 8-byte slots from `rsp` upwards, grouped by
frame, with what each slot means: **return address** (with its function),
**saved registers** (_saved rbx_, _saved rsi_), the 32-byte **shadow space**
the Win64 ABI reserves for every call, and pointers into code (_→
ucrtbase!…_). This is the quickest way to check a hand-written prologue.

### More

- **Start Debugging and Stop at main** (toolbar **▾**) stops at the first
  line of `main`.
- **Attach to Process…** (toolbar **▾**) attaches GDB to a running program (Opcode must run
  as administrator for services running as LocalSystem).
- **Just My Code** (on by default) steps over the C runtime and system
  headers.
- A console program's output reaches the Debug Console when its C runtime
  flushes. Programs that read keyboard input should use
  `debug.externalConsole`, which runs them in their own console window.
- Windows exceptions (access violation, illegal instruction, divide by zero)
  stop the program where they happen. Full SEH filtering is not available
  through GDB.

## 9. Packages

![The package panel searching for "json"](images/packages.png)

**Packages** (activity bar) searches **MSYS2** and **vcpkg** together. Each
result shows its name, version, source (_MSYS2_, _vcpkg_), a short
description and tags: _installed_ (already on this machine) and _essential_
(a well-known library Opcode suggests). Click the name for details (license,
dependencies, size). The drop-down limits the search to one source.

**Add** installs the package and shows the change to `CMakeLists.txt` (and
`vcpkg.json` for vcpkg packages) as a diff in **Review Changes**; nothing is
written until you click **Apply**. The project remembers its packages in
`opcode.project.json`; on another machine, **Restore Project Packages**
installs them. vcpkg is installed on request into
`%LOCALAPPDATA%\Opcode\vcpkg`.

MSYS2 comes first because its packages are prebuilt and fast to install.
Libraries without an MSYS2 package (for example Dear ImGui, magic_enum,
cpp-httplib) come from vcpkg. A project that needs fixed versions uses vcpkg
with a `builtin-baseline` in `vcpkg.json`.

The **Assembly** tab installs macro libraries from Opcode's registry
(`opcode-nasm-win64`, `opcode-gas-win64` with Windows unwind-data macros,
NASMX) and wires their include folders into CMake. **Search GitHub** lists
other assembly repositories; they are marked unvetted, repositories without
a license cannot be added, and an added repository is pinned to its current
commit.

![Include Paths & Libraries](images/include-paths.png)

**Include Paths & Libraries** shows, per target, what it compiles and links
with, and where each item comes from: _CMake_ (your `CMakeLists.txt`),
_toolchain_ (the compiler's defaults), or a package. **Add include
folder…** and **Add library…** write the change into `CMakeLists.txt` (again
as a diff to review).

## 10. Claude

The **Claude** panel uses your own Claude Code: Opcode starts it and talks to
it, but never sees your credentials. If Claude Code is missing, **Install
Claude Code** shows Anthropic's installer command and runs it in a terminal
after you confirm; **Sign In** opens Claude Code to log in.

![Claude explaining an assembly function](images/claude.png)

Start a chat with **New Chat**, or ask about something specific:

- **Ask Claude about This Selection**: the selected code;
- **Ask Claude about This Compiler Error**: an error with its context;
- **Ask Claude about This Crash**: the stop location, registers and
  disassembly;
- **Explain This Instruction Sequence**: line by line;
- **Convert This NASM Code to GAS (or Back)**.

The header shows the session state (_working_, _idle_), the model and the
cost so far. Claude's tool calls are listed in the transcript (here _Read_
of `sum.asm`). Claude can see your editors, diagnostics, build log and
debugger state through Opcode's tools. Anything that changes something
asks first: **Allow**, **Allow for this session** or **Deny**. Write follow-up
messages in the box at the bottom (Ctrl+Enter sends). The drop-down at the
top switches between chats.

## 11. Plugins

![The Plugins panel](images/plugins.png)

The **Plugins** panel (Ctrl+Shift+X) lists bundled, installed and
in-development plugins. Each card shows the version, the source (_bundled_,
_installed_, _dev_), the status (_active_, _not activated_ until first used,
_contributions only_ for plugins without code, or the error) and how much
time it took (_activated in 70 ms · busy 19 ms in 15 calls_). Buttons:
**Reload**, **Tests** (runs the plugin's own tests), **Log**, **Disable** /
**Enable**.

Install a plugin from an `.opx` file (button at the top), a URL (**Install
Plugin from URL…**) or a git repository (**Install Plugin from Git
Repository…**). A plugin that wants to read files, run programs, use the
network, read the debugger or edit text asks for your approval before it
first runs.
**Bisect Plugins** finds the plugin behind a problem by disabling half of
them at a time.

### New Plugin with Claude

![New Plugin with Claude](images/new-plugin.png)

Describe what the plugin should do (or click one of the examples), give it an
id and optionally tick the kinds of contributions you expect (panel,
command, language, toolchain, template, status bar item, hover/completion).
**Build it with Claude** starts Claude Code in the plugin's own workspace. It
writes the plugin, loads it into Opcode, runs its checks and fixes it until
it runs cleanly; you watch the progress. Try the plugin, look at the
generated files (**Files** tab), then **Keep**, **Revise** or **Discard**.

With **Let Claude load, reload and test this plugin without asking each
time**, those steps do not ask for approval during this session. The
plugin's own permissions still need your approval.

To write plugins by hand, see [`PLUGIN_GUIDE.md`](PLUGIN_GUIDE.md).

## 12. Appearance and accessibility

### Themes

![Choosing a colour theme](images/themes.png)

**Color Theme** (Ctrl+K Ctrl+T) lists the bundled themes: Opcode Dark and
Light, Solarized Dark and Light, Nord, Gruvbox Dark, Dracula, One Dark and
Tokyo Night styles, and High Contrast. Use the arrow keys to preview,
Enter to keep, Esc to go back. Every theme colours assembly by instruction
family, register class, directives, labels, immediates and memory operands,
and meets WCAG AA contrast.

| Opcode Light                                  | High Contrast                                          |
| --------------------------------------------- | ------------------------------------------------------ |
| ![Opcode Light theme](images/theme-light.png) | ![High Contrast theme](images/theme-high-contrast.png) |

Windows **high contrast** switches Opcode to its High Contrast theme
automatically (setting `workbench.autoHighContrast`).

### Theme Editor

![The live Theme Editor](images/theme-editor.png)

**Edit Theme (live)** starts from the current theme. Every colour token
(surfaces, text, accents, syntax, assembly roles, …) has a colour picker and
a hex field; changes apply everywhere at once, and each text colour shows
its contrast ratio. **Filter** finds tokens, **Kind** sets dark or light
(which also sets the window backdrop), **Revert preview** throws the changes
away, **Export as theme plugin** saves the result as a plugin you can share.
**Import Theme** reads VS Code (`.json`) and TextMate (`.tmTheme`) themes;
missing colours come from the base theme.

### Other options

- **Zoom** 50–300 % (Ctrl+= / Ctrl+- / Ctrl+0).
- Fonts for the interface and the code are settings; JetBrains Mono is
  bundled and the default code font, ligatures can be turned off.
- Window backdrop (`window.material`): Mica, Acrylic or none.
- Motion follows Windows' "reduce animations".
- Everything works from the keyboard; screen readers get labels for every
  control. A focused tab closes with **Delete**.

## 13. Keyboard shortcuts

![Keyboard Shortcuts](images/keyboard-shortcuts.png)

**Keyboard Shortcuts** (Ctrl+K Ctrl+S) lists every command with its
category, id, shortcuts and where each shortcut comes from (_default_, a
plugin such as _asm-docs_, or _user_).

- **Keymap** picks a preset: Opcode's defaults, **Visual Studio**-style or
  **VS Code**-style.
- **Search commands or keys** filters by name, id or key.
- **Change** records new keys: press them (two keys in a row make a chord
  such as Ctrl+K Ctrl+T). If the keys belong to another command, Opcode says
  so before you assign them. **Add** gives a command without a shortcut one;
  **Remove** takes one away; **Reset** goes back to the preset.
- **Conflicts only** shows keys bound to more than one command.

Your changes are stored on top of the preset in the `keyboard.bindings`
setting. Shortcuts use key positions, like VS Code, so they stay the same
when you switch keyboard layouts.

## 14. Settings

![Settings](images/settings.png)

**Settings** (Ctrl+,) lists every setting, grouped by area, with its title,
description and id (`asmDocs.followCursor`). Switches, lists and text fields
change the value right away. **Search settings** filters by any word.
Plugins add their own settings. Everything is stored in
`%APPDATA%\Opcode\settings.json`, which you can also edit by hand.

## 15. Updates

When `updates.endpoint` is set to an update URL, Opcode checks at startup,
and **Check for Updates** (Help) checks any time. Updates are downloaded,
their signature is checked against Opcode's key, and they install after you
confirm; Opcode restarts into the new version. Update endpoints must use
HTTPS.

## 16. Where things are

| What                   | Where                                           |
| ---------------------- | ----------------------------------------------- |
| Settings, toolchains   | `%APPDATA%\Opcode\`                             |
| Installed plugins      | `%APPDATA%\Opcode\plugins\`                     |
| Plugins in development | `%APPDATA%\Opcode\plugins-dev\`                 |
| Logs                   | `%LOCALAPPDATA%\Opcode\logs\`                   |
| vcpkg, asm packages    | `%LOCALAPPDATA%\Opcode\vcpkg\`, `asm-packages\` |

## 17. Troubleshooting

- **A build cannot find the compiler**: open Toolchain Setup; it validates
  the toolchain and offers fixes.
- **clangd shows wrong errors**: build once (it reads the build's compile
  commands); **Restart Language Servers** if needed.
- **The debugger does not stop at a breakpoint**: build the Debug or
  RelWithDebInfo configuration; a hollow breakpoint says why it could not be
  placed.
- **A plugin misbehaves**: **Show Plugin Log**, **Reload Plugin**, or
  **Bisect Plugins**.
- **Something else**: the **Output** panel (Ctrl+Shift+U) has Opcode's log;
  the log files are in `%LOCALAPPDATA%\Opcode\logs\`.

## 18. What Opcode sends over the network

Nothing, unless you use a feature that needs it: toolchain and package
installs (MSYS2, winget, vcpkg, GitHub releases), the assembly package
registry and GitHub search (only your search words), update checks (when
you set an endpoint), plugins you install from a URL or git, and Claude
Code (which talks to Anthropic itself).
