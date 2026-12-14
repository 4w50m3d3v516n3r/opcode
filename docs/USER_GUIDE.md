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
3. [Menus and toolbars](#3-menus-and-toolbars)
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

| Area            | What it holds                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Title bar**   | The **menu bar** (File, Edit, View, Project, Build, Debug, Tools, Window, Help), the name of the open folder (and _Debugging_ while a session runs), then the window buttons. See [Menus and toolbars](#3-menus-and-toolbars).                                                                                                                                                                   |
| **Toolbars**    | Under the menu bar: **Standard** (new project, open, save, undo/redo, **configuration**, **platform**, run profile, program arguments, **Start**), **Build** (build, rebuild, clean, cancel) and **Debug** (break, stop, restart, stepping, the debug windows). **View > Toolbars** shows or hides each.                                                                                         |
| **Left dock**   | Explorer, Search, Packages, Plugins as tabs.                                                                                                                                                                                                                                                                                                                                                     |
| **Documents**   | Source files and views (assembly output, object info, settings, …) as tabs.                                                                                                                                                                                                                                                                                                                      |
| **Bottom dock** | Output, Build log, Problems, Terminal, Debug Console; while debugging also Variables, Watch and Memory, each in its own group so that several are visible side by side.                                                                                                                                                                                                                          |
| **Right dock**  | When something is placed there: Claude, plugin windows; while debugging Call Stack, Breakpoints, Modules above Registers and Raw Stack.                                                                                                                                                                                                                                                          |
| **Status bar**  | From the left: toolchain status (here _UCRT64 · GCC 16.1.0_; click to open Toolchain Setup), the **run profile** (_Demo_, what Ctrl+F5 runs), the last build result (click for the log), errors and warnings, the language servers (asm-lsp, clangd; green means running). On the right: cursor position, encoding, line endings, language mode, active/total code plugins and the colour theme. |

Each dock holds one or more **tab groups**: the bottom dock side by side,
the left and right docks one above the other. Drag a window's tab onto
another group, also in another dock, to add it there (on a tab: before that
tab), or onto the dock guide that appears while dragging (left, right,
bottom, documents) to give it a group of its own. **Esc** cancels the drag;
**Window > Move Window…** does it without the mouse. The line between two groups and the edge of a dock can be dragged to
resize them. A tab's **×** (or Delete, or a middle click) closes a document
and hides a tool window; the **View** menu brings tool windows back.
**Window > Reset Window Layout** puts everything back.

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

## 3. Menus and toolbars

Everything Opcode can do is in a **menu**, laid out as in Visual Studio:

![The Build menu](images/menus.png)

| Menu        | What is in it                                                                                                                                              |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **File**    | New Project, New File/Folder, Open Folder, Open File, Go to File, Save, Save All, Rename, Delete, Close, Close All Documents, Exit                         |
| **Edit**    | Undo, Redo, Cut, Copy, Paste, Find, Replace, Find in Files, Go to Line/Symbol/Definition; **Advanced**: Format Document, comments, language mode           |
| **View**    | The tool windows (Explorer, Search, Packages, Plugins, Claude, Output, Build Log, Error List, Terminal, Debug Windows), **Toolbars**, the docks, zoom      |
| **Project** | Configure, **Run Profile**, Program Arguments, packages and include paths                                                                                  |
| **Build**   | Build, Rebuild, Clean, Build Current File Only, Cancel, **Configuration**, **Platform**, the assembly, preprocessor and object views, Build Log            |
| **Debug**   | **Windows**, Start/Continue, Start and Stop at main, Start Without Debugging, Attach, Break All, Stop, Restart, stepping, Toggle Breakpoint, Evaluate      |
| **Tools**   | Toolchain Setup, terminals, **Claude**, **Plugins**, one submenu per plugin category with its commands, keyboard shortcuts, themes, **Options** (settings) |
| **Window**  | Move Window, Close Document(s), Reset Window Layout, the list of open documents                                                                            |
| **Help**    | Welcome, Keyboard Shortcuts, Check for Updates, About                                                                                                      |

Each item shows its shortcut on the right; items that do nothing right now
are dimmed. The keyboard works as in Windows: **Alt+F** opens File (the
underlined letter of each menu), **Alt** alone moves to the menu bar, the
arrow keys walk through menus and submenus, **Enter** runs an item and
**Esc** closes the menu. The editor keeps its cursor and selection while a
menu is open.

The **toolbars** under the menu bar hold the frequent actions as buttons and
drop-downs: configuration and platform, the run profile and the program
arguments sit next to **Start**, as in Visual Studio. Hover a button for its
name and shortcut.

When a command needs an answer (pick a file, a process, a theme; type a
name), a small list with a text box opens at the top of the window: type to
filter, **Enter** to choose, **Esc** to cancel. **Go to File** (Ctrl+P)
works the same way.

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
  RelWithDebInfo, MinSizeRel) are chosen in the Standard toolbar (or
  **Build > Configuration / Platform**). They apply to
  builds, runs, debugging, the MSYS2 shell and the language servers.

## 5. Editing

### C and C++

Completion, diagnostics, go to definition, find references and rename come
from **clangd**. Opcode configures it from the build
(`compile_commands.json`), so it sees the same include paths and defines as
the compiler. Until the first build, clangd guesses, and some includes may
be marked as missing.

**Format Document** (Shift+Alt+F) uses clang-format, which is installed
with clangd. A project's own `.clang-format` file always decides. Without
one, the setting `format.braceStyle` chooses where opening braces go:

| Value              | Braces                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------ |
| `attach` (default) | on the same line: `int main(void) {`                                                             |
| `linux`            | on their own line for functions, classes and namespaces (K&R); attached for `if`, `for`, `while` |
| `stroustrup`       | on their own line for functions; `else` and `catch` start a new line                             |
| `allman`           | every brace on its own line                                                                      |

The rest is LLVM's style, with the file's own indentation (`editor.tabSize`
for a new file). **New Project** writes its C and C++ files with the same
braces.

### Refactoring

Every refactoring shows its changes before anything is written. You can
start one in four ways:

- Right-click a name or a selection and choose **Refactor**: the submenu has
  what applies there, with its shortcuts. The Menu key or Shift+F10 opens
  the same menu at the cursor. **Extract Function…** and **Extract
  Variable…** are grey until something is selected.
- **Edit > Refactor > Refactor…** (Ctrl+Shift+R) lists what is possible at
  the cursor or selection, fixes first.
- The light bulb next to the line, or Ctrl+., shows the same list without
  the refactorings of the whole file.
- **Rename Symbol…** (F2) asks for the new name.

**Edit > Refactor** always has all the refactorings of Opcode's own engine.
They look at every configuration of the project (Debug, Release and the others
with their defines), so a name in an `#ifdef` branch that is off in one of
them is found too:

| Refactoring                       | Key           | What it does                                                                                                                                                                                                                                                    |
| --------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rename Symbol**                 | F2            | Type the new name in place; every use changes as you type. **Enter** applies when the engine rates it _Safe_, **Shift+Enter** opens the preview, **Escape** cancels.                                                                                            |
| **Rename or Move File…**          |               | A C/C++ file gets a new name or folder; every `#include` of it and every CMake list that names it follow. Also **Rename** on a file in the Explorer.                                                                                                            |
| **Safe Delete**                   | Alt+Delete    | Deletes a function's, variable's or type's declarations and definition, or lists where it is still used.                                                                                                                                                        |
| **Extract Variable…**             | Ctrl+Alt+V    | The selected expression becomes a variable.                                                                                                                                                                                                                     |
| **Extract Function…**             | Ctrl+R Ctrl+M | The selected statements or expression become a function. Variables they change become reference parameters (pointers in C); a `return` inside works.                                                                                                            |
| **Inline**                        | Ctrl+R Ctrl+I | A local variable, a `typedef` or `using` alias, or a free function is replaced by its value, its type or its body at every use; **Inline Here Only** changes the use at the cursor.                                                                             |
| **Change Signature…**             | Ctrl+R Ctrl+S | A dialog edits a function's parameters (name, type, default, the value the existing calls pass for a new one, order), its return type, `const`, `noexcept` and `[[nodiscard]]`. Every declaration, override and call follows; the preview always opens.         |
| **Move Definition to Source**     |               | A function defined in a header gets its body in the matching source (created when missing); the header keeps the declaration.                                                                                                                                   |
| **Move Definition to Header**     |               | The opposite: the body goes into the header's declaration (a free function becomes `inline`), with the `#include`s it needs.                                                                                                                                    |
| **Move to File…**                 |               | A free function or a class moves to another header (created when missing), its definitions to that header's source. Files that use it include the new header; the old one includes it, or declares the class forward when it only needs a pointer or reference. |
| **Move to Namespace…**            |               | The declarations of a function or class are wrapped in a namespace, and its uses are qualified.                                                                                                                                                                 |
| **Create Matching Header/Source** |               | For a source: a header that declares its functions. For a header: a source that gets the bodies of its inline functions.                                                                                                                                        |

**Introduce Parameter Object…** puts the parameters you tick into a new
struct, declared before the function (or its class), with their defaults
as member initializers; the function takes the struct where the first of
them was, and every call builds it: `scale(ScaleArgs{2, 3})`.

**Class Members > Make Static** makes a member function `static` when its
body does not use `this` (the engine names the first use otherwise);
**Make Const** makes it `const` in the whole hierarchy, and only when the
compiler agrees: a body that changes a member is refused with the
compiler's message. **Convert to Free Function** takes a member out of
its class: the object becomes the first parameter `self`, and `o.f(a)`
becomes `f(o, a)`; a body that uses private members is refused (no
`friend` is added). **Convert to Member Function** does the opposite for a
free function whose first parameter is a class of the project: `f(o, a)`
becomes `o.f(a)`. **Encapsulate Field…** gives a data member a getter
and a setter (the dialog names them; leave the setter empty for none) and
makes it private; `o.x` becomes `o.x()`, `o.x = v` becomes `o.setX(v)` and
`o.x += v` becomes `o.setX(o.x() + v)` everywhere outside the class. Its
address, a non-const reference to it and aggregate initialization of the
class are listed instead.

**Replace Literal with Constant…** (Edit > Refactor) names the number,
character or string at the cursor: the dialog takes the name, the form
(`constexpr`, `static const` or `#define` in C++; `static const`,
`#define`, `enum` or, in C23, `constexpr` in C) and whether only this
literal, every equal one in the function or every equal one in the file
changes. A string becomes an array, so `sizeof` does not change. A name
already used in the file is refused; in C, a `static const` where a
constant expression is needed (a `case` label) is flagged.

**Macros and C Linkage > Macro to Constant…** turns an object-like macro
into a constant where it is defined (the form is picked: `enum`,
`static const` or `constexpr`); **Macro to Function** turns a
function-like macro into an `inline` function (`static inline` in C) whose
parameter types are those of the arguments at every call. Uses stay as
written. A macro tested by `#if` or `#ifdef`, one that assigns an argument,
uses `#` or `##`, or is called with arguments of different types is
listed instead; an argument with side effects that the macro evaluated
twice is flagged, since the function evaluates it once.

**Macros and C Linkage > Make Definitions File-Local** adds `static` to
every function and variable the source file defines that no header
declares and no other file uses (a name used elsewhere stays, and the
preview says where). **Struct to Opaque Handle…**, on a struct in a
header, moves its definition to the source file of the same name; the
header keeps `struct S;` (or `typedef struct S S;`) and, if picked,
`s_create` and `s_destroy`. A file that reads a member or takes the
struct's size blocks the change and is named.

**Macros and C Linkage > Add Const to Pointer Parameters** makes each
pointer parameter `T *` that the function never writes through (and does
not hand on to something that may) a `const T *`, in every declaration;
callers need no change.

The rest of **Class Members** changes a class's shape; each opens a
dialog that lists the members it can move, with the one at the cursor
checked:

- **Extract Interface…** declares the chosen public member functions pure
  virtual in a new class; the class derives from it and its members get
  `override`.
- **Extract Superclass…** moves the chosen members to a new base class.
- **Extract Class…** moves data members (and the functions that use only
  them) to a new class the old one holds as a member; `o.x` becomes
  `o.part.x`.
- **Pull Members Up…** moves members to a base class, **Push Members
  Down…** to every class that derives from this one; a virtual function
  pushed down stays declared in the base.

In each, a moved function that uses a member left behind, a constructor
that initializes a moved field, and a use through the base of a member
pushed down are listed and block the change.

In the Change Signature dialog, Tab moves between fields, Alt+Up and
Alt+Down move the current parameter, Alt+A adds one, Alt+R removes it,
Enter opens the preview and Escape cancels. The line under the table shows
the signature as it will read.

A new source file is added to the CMake list that names the files next to
it; if none does, the preview says so and you add it yourself. When the
engine cannot do a refactoring safely, it says why instead: the name is
used in a macro, a template uses it through a dependent name, the new name
would clash, the moved code uses something that stays behind, and so on.

**Refactor…** also lists clangd's refactorings: extract to a variable or
function, move a function body out of the class or back (define
outline/inline), expand `auto` or a macro, add the missing `case` labels,
add a `using` declaration or remove `using namespace`, declare the special
members, generate a memberwise constructor, convert to a raw string, scoped
enums, and the fixes for compiler and clang-tidy warnings. The list depends
on the code under the cursor.

The **Refactoring Preview** shows:

- the title and a confidence badge: _Safe_, _Needs review_ or _Unsafe_;
- warnings, and blockers that prevent applying;
- every changed file, with a checkbox for each change, and a side-by-side
  diff of the selected file.

Unchecking part of a refactoring that only works as a whole marks it
_Unsafe_. **Apply** changes all files in one step. Files open in an editor
get the change unsaved, like any edit. Files that are not open are written
directly.

**Undo:** right after a refactoring, Ctrl+Z in a changed file undoes the
whole refactoring in every file. **Edit > Refactor > Undo Refactoring** and
**Redo Refactoring** work at any time, as long as the files have not changed
since. If a file changed after the preview, applying stops and asks you to
run the refactoring again; nothing is changed.

**Never changed:**

- files outside the open folder;
- the toolchain's headers;
- build output: `build`, `cmake-build-*` and any folder with a
  `CMakeCache.txt`;
- generated files: those whose first lines say so (`DO NOT EDIT`,
  `@generated`, or the header Bison, flex, Qt's moc or uic writes). Change
  the generator's input instead;
- vendor folders: `third_party`, `external` and `vendor` by default. Set
  others in `refactor.excludedDirs` or in `[paths] excluded` of
  `.opcode/refactor.toml` in the project.

The refactoring engine (`opcode-refactord`) parses the result before you
apply it. Errors the change would add appear as warnings and the badge
shows _Needs review_. When the engine is not installed, or stopped,
refactorings still work, unchecked. **Edit > Refactor > Restart Refactoring
Engine** starts it again after repeated crashes.

**After applying**, a rename, an extract function or a move builds the
project (CMake and Makefile projects) and compares with the last build. A
new error, or a test that fails now, opens next to the diff with **Roll
back** (every file back as before) and **Keep**. Set
`refactor.verifyAfterApply` to `false` to skip this. Before a refactoring
that changes five files or more (`refactor.checkpointFiles`) while the git
working tree has uncommitted changes, Opcode offers a checkpoint: a stash
entry or a WIP commit.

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

### The Explorer

Right-click a file or folder, or press the Menu key or Shift+F10 on the
selected one: **New File…** and **New Folder…** (in that folder, or next to
the file), **Rename…** (F2), **Delete** (Del, to the Recycle Bin), **Copy
Full Path**, **Copy Relative Path**, **Open in File Explorer** and **Open in
Terminal**. Below the files, the menu is that of the open folder.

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

### Clear and copy output

**Output**, **Build**, **Debug Console** and **Terminal** have a button at the
top right that clears them. The context menu of the text has it too, next to
**Copy**. Each also has a command (**Clear Output**, for example) that you can
give keys in [Keyboard shortcuts](#13-keyboard-shortcuts).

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
source. The line above the listing is the exact compiler command. It is in
the **Build** menu and in the editor's context menu.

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
Opcode (NASM itself cannot write DWARF for Windows). The editor's context
menu has **Toggle Breakpoint** too and, while the program is stopped, **Run
to Cursor** and **Set Next Statement** for the line under the mouse.

| Action                 | Shortcut                              |
| ---------------------- | ------------------------------------- |
| Continue / start       | F5                                    |
| Step over / into / out | F10 / F11 / Shift+F11                 |
| Step by instruction    | Ctrl+Alt+I (or **asm**), then F10/F11 |
| Run to cursor          | Ctrl+F10                              |
| Set next statement     | Ctrl+Shift+F10                        |
| Pause / stop / restart | F6 / Shift+F5 / Ctrl+Shift+F5         |

### The toolbars for running and debugging

![The toolbars while the program is paused](images/debug-toolbar.png)

Running and debugging use the Standard and the Debug toolbar under the menu
bar (and the **Debug** menu), from the left:

| Control                                    | What it does                                                                                                                                                                                                    |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Run profile** (_Demo_)                   | Which program Start and Run launch (**Select Run Profile**).                                                                                                                                                    |
| **Program arguments**                      | The command line for the program, for example `--count 10 "my file.txt"`: spaces separate arguments, double quotes keep spaces inside one. Empty uses the run profile's arguments (shown greyed out as a hint). |
| **Start** / **Continue** (F5)              | Builds and starts under GDB; while paused, continues.                                                                                                                                                           |
| **▾** next to it                           | Start Debugging, Start and Stop at main, Run Without Debugging, Attach to Process….                                                                                                                             |
| **Run without debugging** (Ctrl+F5)        | Builds and runs the program in a terminal, with the same arguments.                                                                                                                                             |
| **Break All**, **Stop**, **Restart**       | Pause a running program; end the session; stop and start again (with the current arguments).                                                                                                                    |
| **Step Over**, **Step Into**, **Step Out** | One line (or one instruction) at a time.                                                                                                                                                                        |
| **Run to Cursor**                          | Runs to the line the editor cursor is on.                                                                                                                                                                       |
| **asm**                                    | Step by instruction instead of by line (it opens the Disassembly).                                                                                                                                              |
| **Windows**                                | Opens the debug windows: Call Stack, Variables, Watch, Breakpoints, Registers, Disassembly, Memory, Raw Stack, Modules, Debug Console.                                                                          |
| State (title bar)                          | _Debugging · Running_ or _Debugging · Paused (breakpoint)_ next to the folder name; hover it for the reason of an exception.                                                                                    |

Buttons that do nothing in the current state are dimmed. Hover a button for
its name and shortcut. The arguments are remembered per project and run
profile; they take effect the next time the program starts, and the Debug
Console prints them (_Arguments: --count 10_). **Debug > Program
Arguments…** does the same as the box.

### The debug layout

As in Visual Studio, debugging has its **own window layout**. When a session
starts, Opcode switches to it: Variables and Watch, the Debug Console and the
Output (with the Build log, Problems and Terminal) sit **side by side** in
the bottom dock, Call Stack and Breakpoints above Registers in the right
dock. Each is its own tab group, so the Output stays visible while you step.
When the session ends, the layout you had before comes back. Both layouts
remember every change: a window you move or close while debugging is where
you left it the next time you debug. **Window > Reset Window Layout** resets
the layout that is showing.

When the program runs to its end, the **Debug Console** stays in front with
its output and exit code. A breakpoint that never bound (GDB found no code
for its line in the program) is listed there, so a run that did not stop
says why. Breakpoints work in a file opened through a link or junction to
another folder or drive (`F:\src` → `E:\src`): Opcode gives GDB the real
path, which is the one in the debug info.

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
- **Variables**: arguments, locals and registers of the selected frame. What
  you open or close stays that way while you step.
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
the `(gdb)` prompt, for example `print values[0]` or `x/8gx $rsp`. Output
appears as the program writes it, also without a newline; `\b` and `\r` work
as in a console window. Text is read as UTF-8, otherwise in the Windows code
page.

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
- Programs that read keyboard input should use `debug.externalConsole`, which
  runs them in their own console window.
- Windows exceptions (access violation, illegal instruction, divide by zero)
  stop the program where they happen. Full SEH filtering is not available
  through GDB.

## 9. Packages

![The package panel searching for "json"](images/packages.png)

**Packages** (View > Packages) searches **MSYS2** and **vcpkg** together. Each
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
**Enable**, **Delete**.

**Disable** keeps a plugin but stops it. **Delete** removes an installed or
in-development plugin for good: after you confirm, its folder and its stored
data go to the Recycle Bin, its permission approval is withdrawn, its
windows close and the list refreshes. Bundled plugins come with Opcode and
cannot be deleted (the button is dimmed); disable them instead.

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

### Language

Opcode speaks English and German. It follows the language of Windows unless
you set **Language** in **Settings** (`ui.language`). Menus and windows switch
right away; the editor's own texts (find box, command palette) follow after
**Help > Reload Window**. What other programs say stays English: the
compiler, linker, GDB, CMake, the language servers, the refactoring engine
and plugins, and Opcode's own log in **Output**.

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
