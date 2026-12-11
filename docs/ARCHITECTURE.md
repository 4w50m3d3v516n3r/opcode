# Opcode — Architecture

Status: living document. Last updated at M4.
Related: [ADR index](adr/README.md) · [Open questions & risks](OPEN_QUESTIONS.md) · Spec: [`SPEC.md`](../SPEC.md)

Opcode is a Windows IDE for C, C++, NASM and GAS, built on the GNU/MinGW-w64
toolchain. It is a Tauri 2 application: a Rust core owns all services, a
SolidJS UI running in WebView2 renders them, and every feature (including the
built-in ones) is delivered as a plugin over one public API.

---

## 1. Process model

```
┌──────────────────────── Opcode.exe (Tauri 2, Rust) ────────────────────────┐
│  opcode-core (lib)                                                          │
│   CommandBus · Settings · PluginRegistry · Paths · Workspace · Search       │
│  opcode-lsp-host (lib) — spawn servers, frame JSON-RPC, report exits        │
│   ── later milestones ── opcode-toolchain · opcode-build · opcode-pkg       │
│                          opcode-dap · opcode-mcp                            │
│                                                                             │
│  opcode-app (bin) — Tauri glue: IPC, events, window, opcode-plugin://,      │
│                     file watcher, ConPTY terminals, LSP process registry    │
├─────────────────────────────────────────────────────────────────────────────┤
│  WebView2: SolidJS UI (one window)                                          │
│   Shell (menu bar, toolbars, dock layout, notifications, status bar)       │
│   Monaco (lazy, one shared editor) · LSP client · Explorer · Search · xterm │
│   PluginHost ── spawns one Web Worker per activated plugin                  │
│                └─ sandboxed iframes for plugin UI (M6)                      │
└─────────────────────────────────────────────────────────────────────────────┘
        │ child processes, JSON-RPC over stdio / named pipes (M1+)
        ├─ clangd, asm-lsp                     language servers
        ├─ gdb -i dap                           debug adapter
        ├─ plugin sidecars                      native plugins
        └─ claude -p --*-format stream-json     Claude Code (ADR-004)
```

Rules:

- **The Rust core owns state and side effects.** File system, processes,
  settings, toolchains, builds and the command registry live in Rust. The UI is
  a client: it renders state and turns input into commands.
- **The UI owns presentation-only state**: layout geometry, which panel is
  focused, the design and the debug window layout, which toolbars show. That
  state is persisted through the settings service (`workbench.*` keys), not
  in browser storage.
- **Plugins are clients too.** They never get Tauri IPC directly; they talk to
  the PluginHost through a typed `postMessage` bridge, and the PluginHost
  forwards allowed calls to the core (ADR-003).
- **External tools are always separate processes** (licensing, Section 14 of
  the spec; crash isolation). No GPL code is linked into Opcode.

## 2. Module map

| Module                   | Kind             | Milestone | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | ---------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/opcode-core`       | Rust lib         | M0, M1    | Command registry and dispatch, settings (load/merge/validate/persist), plugin manifest discovery and validation, app paths; M1: encoding-aware file I/O and gitignore-aware enumeration (`workspace`), parallel search with ripgrep's crates (`search`, ADR-006). No Tauri dependency, so it is unit-testable and reusable from the MCP server.                                                                                                                                                                                                       |
| `core/opcode-app`        | Rust bin         | M0, M1    | Tauri setup, IPC handlers, events, `opcode-plugin://` scheme, startup benchmark; M1: open folder + file watcher (`notify`, coalesced 150 ms), fs commands (delete goes to the Recycle Bin), ConPTY terminals (`portable-pty`), LSP process registry with spawn generations. Thin; delegates to the libraries.                                                                                                                                                                                                                                         |
| `core/opcode-toolchain`  | Rust lib         | M2        | Declarative toolchains from plugins (ADR-009): environments (MSYS2 UCRT64/MINGW32, standalone MinGW-w64), detection, version checks, validation probes incl. the GDB DAP handshake, and `toolchains.json` v2 with one validated environment per architecture (Q24).                                                                                                                                                                                                                                                                                   |
| `core/opcode-build`      | Rust lib         | M3        | Build & run (ADR-011): project model (CMake, Makefile, single-file quick projects, `opcode.project.json`), presets without machine paths, the generated CMake toolchain file, CMake File API targets, build plans and a streaming runner with process-tree cancel, plugin problem matchers, build-log sections and `.ninja_log` timings, assembly/preprocessed/PE views, and the template engine.                                                                                                                                                     |
| `core/opcode-nasm-dwarf` | Rust lib + bin   | M4        | NASM source-level debug info (ADR-010): converts NASM's CodeView line tables (`-g -F cv8`) into DWARF 4 inside the COFF object (x64/x86). Runs as `opcode.exe --nasm-dwarf` in builds.                                                                                                                                                                                                                                                                                                                                                                |
| `core/opcode-dap`        | Rust lib         | M4        | Debug sessions (ADR-002): `gdb -i dap` behind a proxy; `opcode/*` requests (registers with lanes and change history, raw stack, unwind check, set PC, run to line, data breakpoints, Just My Code) through `evaluate` and a GDB Python helper.                                                                                                                                                                                                                                                                                                        |
| `core/opcode-refactor`   | Rust lib         | R0–R1     | Refactoring orchestrator (ADR-015, ADR-017): plans from LSP workspace edits (clangd tweaks, rename, fix-its) and from the engine (ADR-019, ADR-021, ADR-022, including created files), guards (folder, toolchain headers, vendor and build dirs), changed-range clang-format, atomic multi-file transactions with rollback, one-step undo/redo, per-configuration compile databases, and the supervised `opcode-refactord` client. Golden tests drive clangd and the engine (`tests/refactor/golden`); the corpus renames in real projects (ADR-020). |
| `core/opcode-refactord`  | C++ (LibTooling) | R0–R1     | The refactoring engine's transformer (ADR-015, ADR-016): JSON-RPC over stdio, overlay VFS, per-configuration compile databases, `document/check` (the pre-apply parse, ADR-018); rename, include fixup, safe delete, extract, inline and the moves, each checked by parsing every affected unit in every configuration (ADR-019, ADR-021, ADR-022). Built by `npm run build:refactord` against MSYS2's LLVM (pinned in `llvm-version.txt`).                                                                                                           |
| `core/opcode-lsp-host`   | Rust lib         | M1        | Spawn language servers (no console window, foreign compiler include variables removed), frame JSON-RPC over stdio, report exits, resolve commands from search paths. Protocol semantics live in the UI client (ADR-007).                                                                                                                                                                                                                                                                                                                              |
| `core/opcode-pkg`        | Rust lib         | M5        | Packages (ADR-012): pacman output and CMake usage from installed files, the vcpkg port index, `vcpkg.json` and `usage`, the CMakeLists editor with unified diffs, the essentials catalog type, and the asm registry (SHA-256-checked installs into the per-user store, CMake helper, GitHub search). The app runs the plans; vcpkg manifest mode is wired into configure by `opcode-build`.                                                                                                                                                           |
| `opcode.exe --mcp`       | Rust (in app)    | M6        | The IDE's MCP server (ADR-004): `opcode.exe --mcp <pipe> <session>` relays Claude Code's stdio to a per-session named pipe served by the app (`mcp.rs`); tools are answered by the UI. `claude.rs` supervises Claude Code sessions (headless stream-json); `plugin_admin.rs` handles permission grants, plugin storage, `.opx` install/pack/signatures (`opcode-core::opx`) and plugin development workspaces (ADR-013).                                                                                                                              |
| `ui/`                    | SolidJS          | M0, M1    | Shell (menus, toolbars), dock layout with tab groups, theming, PluginHost; M1: Monaco editor host and documents, LSP client + Monaco providers, Explorer, quick open, search, terminal, Problems, Markdown panels for plugins.                                                                                                                                                                                                                                                                                                                        |
| `plugin-api/`            | TS package       | M0, M6    | `@opcode/api` typings (API v1, the source of the generated `docs/api/`), the worker-side runtime shim, the manifest schema, the plugin workspace scaffold and three reference plugins.                                                                                                                                                                                                                                                                                                                                                                |
| `scripts/Install-*.ps1`  | PowerShell       | M2        | Idempotent, resumable installers (MSYS2 from winget or a SHA-256-verified GitHub release, pacman `--needed` packages, NASM, clangd, vcpkg) with JSON progress events and logs; Pester tests in `scripts/setup`.                                                                                                                                                                                                                                                                                                                                       |
| `plugins/*`              | bundled plugins  | M0+       | M0: `hello`, `themes-core`. M1: `lang-c-cpp` (clangd), `lang-nasm`, `lang-gas`, `asm-lsp`, `asm-docs` (opcode DB, ADR-005). Plugins with code are TypeScript bundled by esbuild (`npm run build:plugins`).                                                                                                                                                                                                                                                                                                                                            |

Crates are created when their milestone starts, not before (rule 5: no empty
abstractions).

## 3. Data flow

### 3.1 Commands (the Command Bus)

Every user-visible action is a command: a string id (`workbench.showOutput`,
`build.run`), a title, a category, an optional JSON-Schema for its arguments,
and an **owner**: where the handler runs.

```
 keybinding / menu / toolbar / plugin / MCP / Claude
                     │  execute(id, args)
                     ▼
          ┌─────── CommandBus (Rust) ───────┐
          │ lookup descriptor → owner       │
          │  Core   → call Rust handler     │
          │  Webview→ emit command://invoke │──► UI dispatches to its own handler
          │           await command_resolve │◄── or to a plugin worker, then
          └─────────────────────────────────┘    resolves with the result
```

- The registry is the single source of truth for "what commands exist". That
  matters later: the MCP server's `list_commands` and `run_command` read it
  directly, with no UI round trip.
- Webview-owned commands (UI and plugin handlers) are registered by the UI at
  startup with `commands_register`. When the webview reloads, its
  registrations are dropped and re-created.
- Commands contributed by a plugin manifest are registered **before** the
  plugin runs, with owner `Plugin(id)`. Executing one triggers activation
  (`onCommand:<id>`), the core waits for the plugin to register the real
  handler, then dispatches. This is how lazy activation works.
- Calls are async with a timeout (default 30 s; long operations should return
  quickly and report through the Task API instead).

### 3.2 Settings

- Layers, lowest to highest: **defaults** (from schemas) → **user**
  (`%APPDATA%\Opcode\settings.json`) → **workspace** (`.opcode/settings.json`,
  M3).
- The schema is assembled at startup from core settings plus every plugin's
  `contributes.configuration`. Writes are validated against it; invalid writes
  are rejected with a message. An invalid user file never crashes the app: bad
  keys are reported and ignored, and the rest still applies.
- Changes are broadcast as `settings://changed` with the changed keys.

### 3.3 Plugins

```
startup: core scans  <resources>/plugins  and  %APPDATA%\Opcode\plugins
         → parses plugin.json (no plugin code runs) → validates
         → registers static contributions: commands, keybindings, themes,
           configuration, (M1+) languages, grammars, …
UI:      receives the manifest list, applies themes/keybindings/menus
         activation event fires (onStartupFinished, onCommand:x, onLanguage:y)
         → PluginHost fetches main via opcode-plugin://<id>/<main>
         → new Worker(bootstrap) → bootstrap import()s plugin as a blob module
         → plugin.activate(api, context)
```

Details in ADR-003.

### 3.4 Theming

Themes are static JSON contributions (`contributes.themes`). A theme defines
**semantic tokens** (surface levels, text, accent, borders, diagnostics,
syntax roles including assembly-specific roles). The UI maps tokens to CSS
custom properties on `:root` (`--op-surface-1`, `--op-accent`, …). Components
only reference tokens, never raw colors. Switching theme is one style
recalculation; no reload. Token names are listed in
`plugin-api/src/theme-tokens.ts` and validated on load; missing or invalid
tokens keep the built-in defaults from `ui/src/styles/base.css` (Opcode Dark)
and are reported in the Output panel. A unit test enforces that every bundled
theme defines every token and meets WCAG AA contrast for text, syntax,
assembly and diagnostic roles.

Mica is enabled through Tauri's window effects; surfaces whose token alpha is
below 1 let it show through. On systems without Mica the window background
token is used as is.

## 4. Plugin API surface (v0.2 at M1, v1 at M6)

`@opcode/api` is types + a runtime injected into the worker. Plugins
receive it as the first argument of `activate`; they never import a runtime
module, so the API object is always the host's version. `context.baseUrl`
points at the plugin's folder for loading bundled data.

| Namespace                                                                                          | Available                                                                                         | Later                                              |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `commands`                                                                                         | `registerCommand`, `executeCommand`, `getCommands` (M0)                                           |                                                    |
| `ui`                                                                                               | `showNotification` (M0); `setPanelContent` (Markdown, sanitised), `revealPanel` (M1)              | status bar items, quick picks, webview panels (M6) |
| `settings`                                                                                         | `get`, `update`, `onDidChange` (M0)                                                               |                                                    |
| `log`                                                                                              | `info`, `warn`, `error` to the plugin's output channel (M0)                                       |                                                    |
| `languages`                                                                                        | `registerHoverProvider`, `registerCompletionProvider` (M1)                                        | definition, code actions, diagnostics              |
| `editor`                                                                                           | `onDidChangeCursor`, `getActiveDocument`, `replaceSelection`/`setText` (`editor` permission) (M1) | decorations, code lenses (machine-code lens, M3)   |
| `workspace`, `toolchains`, `build`, `debug`, `packages`, `templates`, `themes`, `tasks`, `storage` | —                                                                                                 | M2–M6                                              |

Static contributions (read without running plugin code): `commands`,
`keybindings`, `themes`, `configuration` (M0); `languages`, `grammars` (Monarch
JSON or a built-in tokenizer), `languageServers` (command, args with
`${msys2Root}`/`${userHome}`, search paths, path setting, install hint,
`disabledFeatures`) and `panels` (M1). Activation events: `*`,
`onStartupFinished`, `onCommand:<id>`, `onLanguage:<id>`.

Manifest (`plugin.json`) fields: `id`, `name`, `version`, `engine`, `main`,
`ui`, `activationEvents`, `contributes`, `permissions`, `dependencies`. The
JSON Schema lives at `plugin-api/schema/plugin.schema.json` and is used both by
the core (validation) and by editors (completion).

## 5. Performance strategy

- Cold start: the Rust side does no blocking I/O before the window is shown
  except reading settings and manifests (both small, read in parallel). The UI
  bundle is code-split: the shell loads first; Monaco (M1), the settings editor
  and panels load on demand.
- Startup benchmark mode: `Opcode.exe --bench-startup` records the process
  start, the UI calls `app_ready` after the first frame with interactive
  content, and the app prints a JSON timing line and exits.
  `scripts/Measure-Startup.ps1` runs it N times and fails above budget. Like
  the other budgets it runs on developer machines (docs/PERF.md), not on CI's
  shared runners.
- No layout thrash in the shell: the dock layout uses CSS grid with sizes
  from signals; splitter drags update one CSS variable per frame.

## 6. Paths

| What                  | Where                                                       |
| --------------------- | ----------------------------------------------------------- |
| User settings         | `%APPDATA%\Opcode\settings.json`                            |
| Toolchains            | `%APPDATA%\Opcode\toolchains.json` (M2)                     |
| User plugins          | `%APPDATA%\Opcode\plugins\<id>\`                            |
| Plugin dev workspaces | `%APPDATA%\Opcode\plugins-dev\<name>\` (M6)                 |
| Logs                  | `%LOCALAPPDATA%\Opcode\logs\`                               |
| Bundled plugins       | `<install>\plugins\` (dev: repo `plugins/`)                 |
| Asm package registry  | `<install>\registry\` (dev: repo `registry/`) (M5)          |
| Asm package store     | `%LOCALAPPDATA%\Opcode\asm-packages\<name>\<version>\` (M5) |
| vcpkg (on demand)     | `%LOCALAPPDATA%\Opcode\vcpkg\` (`packages.vcpkgRoot`) (M5)  |

`OPCODE_HOME` overrides the `%APPDATA%\Opcode` root (used by tests so they never
touch the real profile).

## 7. Testing

| Level     | Tooling                                                                                                              | Where                         |
| --------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| Rust unit | `cargo test`                                                                                                         | inside each crate             |
| UI unit   | Vitest (jsdom)                                                                                                       | `ui/src/**/*.test.ts`         |
| E2E       | `tauri-driver` + msedgedriver, driven by a ~100-line W3C WebDriver client (`tests/e2e/webdriver.mjs`) on `node:test` | `tests/e2e/`                  |
| Perf      | `--bench-startup` + PowerShell harness                                                                               | `scripts/Measure-Startup.ps1` |
| Lint      | `cargo clippy -D warnings`, `cargo fmt --check`, Biome, `tsc --noEmit`                                               | CI                            |
