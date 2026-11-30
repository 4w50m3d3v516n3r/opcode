# Opcode user guide

Opcode is a Windows IDE for C, C++ and x86/x86-64 assembly (NASM and GAS)
on the GNU toolchain (GCC/MinGW-w64, GDB, binutils, NASM, CMake). This guide
walks through everyday use; [`PLUGIN_GUIDE.md`](PLUGIN_GUIDE.md) covers
writing plugins.

Everything Opcode can do is a **command**. Press **Ctrl+Shift+P** (or click
the search box in the title bar) and type: every command in this guide is
there, with its shortcut.

## 1. Install and first start

Run `Opcode_<version>_x64-setup.exe`. It installs for your user only (no
administrator rights) and adds a Start menu entry. Windows may warn that the
installer is from an unknown publisher until Opcode ships with a code-signing
certificate.

On first start, **Toolchain Setup** opens. It looks for MSYS2 (UCRT64 for
x64, MINGW32 for x86), standalone MinGW-w64, NASM, CMake, Ninja, GDB and
clangd, and either uses what you have or installs what is missing from the
official sources (MSYS2's package repositories, or winget). It then
**validates** them by building, running and debugging small programs in C,
C++, NASM, GAS Intel and GAS AT&T. When a probe fails, Setup says why and
offers a fix (install the tool, point to it, or detect again).

Setup can be reopened any time (status bar, toolchain item). The installers
also run by hand, for offline machines:
`powershell -ExecutionPolicy Bypass -File scripts\Install-Toolchains.ps1`.

## 2. Projects

- **New Project** (Ctrl+Shift+N): pick a template — console C/C++, Win32 GUI,
  DLL, static library with tests, Windows service, COM server, Direct3D 11,
  SDL2 + Dear ImGui, ASIO echo server, NASM and GAS console and GUI
  programs, mixed C++/NASM/GAS, an inline-asm playground, a SIMD lab — and
  optionally **libraries** to add (Boost, ASIO, fmt, nlohmann/json,
  Catch2, …, suggested by project kind). Every project is an ordinary CMake
  project with presets that works in any CMake tool.
- **Open Folder** (Ctrl+K Ctrl+O): CMake folders, Makefile folders, or any
  folder. A single `.c`, `.cpp`, `.asm` or `.S` file builds on its own.
- The **architecture** (x64/x86) and **configuration** (Debug, Release,
  RelWithDebInfo, MinSizeRel) are chosen in the title bar.

## 3. Editing

- C and C++: completion, diagnostics, go to definition, rename and
  formatting come from clangd, configured from the build automatically.
- Assembly: NASM and GAS (Intel and AT&T) highlighting by instruction family
  and register class, completion and diagnostics (asm-lsp), and the
  **Instruction Docs** pane: hover or put the cursor on an instruction to
  see its forms, flags, CPU extension and the same line in the other syntax
  (Intel ⇄ AT&T). **Convert GAS File (Intel ↔ AT&T)** rewrites a GAS file; **Convert Selection** a part of it.
- **Go to File** (Ctrl+P), **Search** (Ctrl+Shift+F, respects `.gitignore`),
  **Terminal** (Ctrl+\`), **Problems** (Ctrl+Shift+M).

## 4. Build and run

| Action                  | Default shortcut |
| ----------------------- | ---------------- |
| Build                   | Ctrl+Shift+B, F7 |
| Build current file only | Ctrl+F7          |
| Rebuild                 | Ctrl+Alt+F7      |
| Run without debugging   | Ctrl+F5          |
| Cancel the build        | Ctrl+Break       |

The **Build Log** groups output by step and target, links every error to
its line, and shows the slowest files. Compiler errors also appear in
**Problems** and as squiggles. **Run profiles** (status bar) choose what
Ctrl+F5 runs; programs run in the terminal with the toolchain's DLLs on
PATH.

Views for any C/C++ file: **View Assembly Output** (Intel or AT&T, mapped to
your source lines; **Save as GAS file** keeps it), **View Preprocessed
Output**, and **Object Info** for `.exe`/`.dll`/`.o` files (headers,
sections, imports, exports, symbols).

## 5. Debugging

F5 starts debugging with GDB. Breakpoints (F9, also with conditions, hit
counts and log messages) work in C, C++, NASM and GAS sources.

| Action                 | Shortcut                      |
| ---------------------- | ----------------------------- |
| Continue / start       | F5                            |
| Step over / into / out | F10 / F11 / Shift+F11         |
| Step by instruction    | Ctrl+Alt+I, then F10/F11      |
| Run to cursor          | Ctrl+F10                      |
| Set next statement     | Ctrl+Shift+F10                |
| Pause / stop / restart | F6 / Shift+F5 / Ctrl+Shift+F5 |

The **Run & Debug** panel shows threads, the call stack, variables,
registers, watches, breakpoints and loaded modules. The **Registers** view
highlights what changed and splits SIMD registers into lanes; the
**Disassembly** view interleaves source, marks jumps and lets you set
breakpoints on instructions; **Memory** edits bytes in several formats;
**Raw Stack** labels return addresses, shadow space and saved registers.
"Just My Code" (on by default) steps over the runtime and system headers.

## 6. Packages

**Packages** (activity bar) searches MSYS2 and vcpkg together. **Add**
installs the package and shows the change to `CMakeLists.txt` (and
`vcpkg.json`) as a diff; nothing is written until you click **Apply**. The
project remembers its packages in `opcode.project.json`; on another machine,
**Restore Project Packages** installs them. vcpkg is installed on request
into `%LOCALAPPDATA%\Opcode\vcpkg`.

The **Assembly** tab installs macro libraries from Opcode's registry
(`opcode-nasm-win64`, `opcode-gas-win64` with Windows unwind-data macros,
NASMX) and wires their include folders into CMake. **Search GitHub** lists
other assembly repositories; they are marked unvetted.

**Include Paths & Libraries** shows what each target compiles and links
with, and where each item comes from.

## 7. Claude

The **Claude** panel uses your own Claude Code (it never sees your
credentials). If Claude Code is missing, **Install Claude Code** runs
Anthropic's installer in a terminal; **Sign In** opens Claude Code to log in.

- Ask about a selection, a compiler error, or a crash (with registers and
  disassembly); explain an instruction sequence; convert NASM ⇄ GAS.
- Claude can see your editors, diagnostics, build log and debugger state
  through Opcode's tools. Anything that changes something asks first:
  **Allow**, **Allow for this session** or **Deny**.
- **New Plugin with Claude** (Plugins panel): describe a plugin; Claude
  builds it, loads it into Opcode and fixes it until it runs. Try it, look
  at the generated files (**Files** tab), then **Keep**, **Revise** or
  **Discard**.

## 8. Plugins

The **Plugins** panel lists bundled, installed and in-development plugins
with their status and how much time they take. Install a plugin from an
`.opx` file, a URL or a git repository. A plugin that wants to read files,
run programs, use the network, read the debugger or edit text asks for
your approval first. **Bisect Plugins** finds the plugin behind a problem by
disabling half of them at a time. Write your own:
[`PLUGIN_GUIDE.md`](PLUGIN_GUIDE.md).

## 9. Appearance and accessibility

- **Themes** (Ctrl+K Ctrl+T): Opcode Dark and Light, Solarized Dark and
  Light, Nord, Gruvbox Dark, Dracula, One Dark and Tokyo Night styles, and
  High Contrast. Every theme colours assembly by instruction family,
  register class, directives, labels, immediates and memory operands, and
  meets WCAG AA contrast.
- **Edit Theme (live)** changes any colour and shows it everywhere at once,
  with the contrast ratio of each text colour; **Export as theme plugin**
  saves it. **Import Theme** reads VS Code (`.json`) and TextMate
  (`.tmTheme`) themes.
- Windows **high contrast** switches Opcode to its High Contrast theme
  automatically (setting `workbench.autoHighContrast`).
- **Zoom** 50–300 % (Ctrl+= / Ctrl+- / Ctrl+0). Fonts for the interface and
  the code are settings; JetBrains Mono is bundled, ligatures can be turned
  off. Window backdrop: Mica, Acrylic or none. Motion follows Windows'
  "reduce animations".
- Everything works from the keyboard; screen readers get labels for every
  control. A focused tab closes with **Delete**.

## 10. Keyboard shortcuts

**Keyboard Shortcuts** (Ctrl+K Ctrl+S) shows every command and its keys.
Choose a preset — Opcode's defaults, **Visual Studio**-style or **VS
Code**-style — then change any shortcut: click **Change**, press the keys
(two keys in a row make a chord such as Ctrl+K Ctrl+T). If the keys belong
to another command, Opcode says so before you assign them. **Reset** goes
back to the preset.

## 11. Settings

**Settings** (Ctrl+,) lists every setting with its description; plugins add
their own. They are stored in `%APPDATA%\Opcode\settings.json`.

## 12. Updates

When `updates.endpoint` is set to an update URL, Opcode checks at startup
and **Check for Updates** (Help) checks any time. Updates are downloaded,
their signature is checked against Opcode's key, and they install after you
confirm; Opcode restarts into the new version.

## 13. Where things are

| What                   | Where                                           |
| ---------------------- | ----------------------------------------------- |
| Settings, toolchains   | `%APPDATA%\Opcode\`                             |
| Installed plugins      | `%APPDATA%\Opcode\plugins\`                     |
| Plugins in development | `%APPDATA%\Opcode\plugins-dev\`                 |
| Logs                   | `%LOCALAPPDATA%\Opcode\logs\`                   |
| vcpkg, asm packages    | `%LOCALAPPDATA%\Opcode\vcpkg\`, `asm-packages\` |

## 14. Troubleshooting

- **A build cannot find the compiler**: open Toolchain Setup; it validates
  the toolchain and offers fixes.
- **clangd shows wrong errors**: build once (it reads the build's compile
  commands); **Restart Language Servers** if needed.
- **A plugin misbehaves**: **Show Plugin Log**, **Reload Plugin**, or
  **Bisect Plugins**.
- **Something else**: the **Output** panel (Ctrl+Shift+U) has Opcode's log;
  the log files are in `%LOCALAPPDATA%\Opcode\logs\`.

## 15. What Opcode sends over the network

Nothing, unless you use a feature that needs it: toolchain and package
installs (MSYS2, winget, vcpkg, GitHub releases), the assembly package
registry and GitHub search (only your search words), update checks (when
you set an endpoint), plugins you install from a URL or git, and Claude
Code (which talks to Anthropic itself).
