# ADR-013: Plugin API v1, the Plugin Manager, and AI-built plugins

Status: Accepted (M6)

## Context

Spec §10–11: a public, versioned plugin API (`commands`, `workspace`,
`editor`, `languages`, `toolchains`, `build`, `debug`, `packages`,
`templates`, `ui`, `themes`, `settings`, `tasks`/`progress`, `storage`,
`log`) with typings and generated docs; logic in Web Workers, UI in
sandboxed iframes, native code in sidecars; hot reload, bisect, per-plugin
CPU/memory/activation statistics; `.opx` packages (zip + manifest +
signature) installable from a file, URL or git repository; least-privilege
permissions approved before first activation; and a "build me a plugin"
flow in which Claude Code writes a plugin in `plugins-dev`, validates and
hot-loads it through Opcode's MCP server, and the user keeps, revises or
discards it.

## Decision

1. **API v1 = v0.2 + new namespaces**, still passed into `activate(api, ctx)`
   (ADR-003). Added: `workspace` (files, open, save events), `build` (info,
   run, finished events, PE info), `debug` (stack, registers, disassembly,
   stop events), `tasks` (`run` a program, `withProgress`), `network`
   (`fetch`), `storage`, `toolchains`, `themes`, `templates`, `packages`;
   `ui` gained webview messaging, quick pick, input box and status bar
   items; `languages` gained diagnostics. Modules may export `tests` (named
   self-tests, run inside the IDE against the real API).
2. **Versioning.** The core is API 1.0.0. A manifest whose `engine` does not
   match 1.x but matches 0.2.0 still loads, with a deprecation warning in
   the Plugin Manager (v1 is a superset). Future breaking changes bump the
   major version; plugins declare the range they were written for.
3. **Permissions are enforced in the PluginHost** on every RPC (the worker
   has no IPC): `fs:project` vs `fs:any` is decided per path (inside the
   open folder or not, after normalisation), `process:spawn` for
   `tasks.run`, `network` for `network.fetch`, `debug` for debug state and
   events, `editor` for edits. Workers cannot reach the network at all: the
   page CSP's `connect-src` allows only Opcode's own schemes, and blob
   workers inherit it, so `network.fetch` (HTTPS only, through the core's
   `curl.exe`) is the only way out. Non-bundled plugins that declare
   permissions start as **needs approval**; the user approves in the Plugin
   Manager; grants are stored per plugin (`plugin-grants.json`) and cover
   later versions with the same major version and no new permissions.
4. **Webview panels** are `contributes.panels[].webview` HTML pages in an
   `<iframe sandbox="allow-scripts">` (no same-origin, forms or popups),
   served by `opcode-plugin://` with their own CSP (only the plugin's files,
   inline code allowed, `connect-src 'none'`). Messages go page ⇄ host ⇄
   worker; the host identifies the sending iframe by its window, never by
   message content, and sends the theme on load and on change.
5. **Native sidecars are not part of v1.** No plugin needs one yet:
   `tasks.run` covers running native tools, and the core's own services
   (LSP, DAP, toolchains) are contributed declaratively. The JSON-RPC
   sidecar contribution point is deferred until a plugin needs it (rule 5:
   no empty abstractions).
6. **Statistics.** The worker runtime measures the time spent in plugin code
   (activation, commands, providers, listeners, tests) and reports it every
   two seconds; the Plugin Manager shows activation time, busy time and
   calls in total and in the last minute. **Per-plugin memory is not
   available** (spec rule 7): WebView2 exposes no per-worker memory API
   (`performance.measureUserAgentSpecificMemory` needs cross-origin
   isolation, which the Tauri webview does not have, and `performance.memory`
   is not available in workers). The closest alternative is busy time,
   which is what makes a plugin slow; whole-webview memory is part of the
   M7 performance audit.
7. **Bisect** disables half of the enabled third-party plugins with code,
   asks whether the problem persists, and halves again; the original
   enabled/disabled state is restored at the end and the user decides
   whether to disable the culprit.
8. **`.opx` packages** are zips (Windows' `tar.exe`, no new dependency) of
   the plugin folder plus an optional `signature.json`: Ed25519 over the
   SHA-256 of a sorted `path\0sha256` list of every file. A signature by a
   key in `plugins.trustedPublishers` installs as verified; a valid
   signature by another key shows the publisher name as unverified; an
   unsigned package installs after a confirmation; a package whose files do
   not match its signature is refused. `opcode.exe --new-plugin-key` and
   `--pack-plugin` create keys and packages. Installs from a URL (https,
   `curl.exe`) or a git repository (`git clone --depth 1`) go through the
   same checks. There is no marketplace; the install-from-URL path is what
   a future index would use.
9. **Development workspaces** live in `%APPDATA%\Opcode\plugins-dev\<id>`, a
   third discovery root (source `dev`). The scaffold holds `plugin.json`,
   `extension.js` (plain ES module with JSDoc types: Claude Code needs no
   Node toolchain to build a plugin), the API typings (`types/index.ts`, the
   source of truth with doc comments), the manifest schema,
   `docs/PLUGIN_GUIDE.md`, three reference plugins (commands/status bar/
   storage, webview panel, language with grammar and a tool-running build
   command) and a `CLAUDE.md` with the rules and the loop "validate → load →
   logs → tests, fix and repeat". **Keep** copies the plugin without the
   workspace extras to the installed plugins; **Discard** moves the
   workspace to the Recycle Bin; **Revise** sends the user's feedback to the
   same Claude session.
10. **MCP tools for plugins:** `plugin_validate` (manifest, files, grammars,
    command ids, and the main module loaded in a scratch worker),
    `plugin_load`/`plugin_reload` (rescan, the permission approval if
    needed, activate; returns status and log), `plugin_unload`,
    `plugin_logs`, `run_plugin_tests`, `plugin_scaffold`.
11. **API docs** are generated from the typings' doc comments
    (`scripts/gen-api-docs.mjs` → `docs/api/README.md`); `npm run lint`
    fails when they are stale.

## Consequences

- A plugin can be written without a build step; TypeScript and libraries
  need a bundler (documented).
- Grammar changes apply on reload (grammars already in use are re-fetched
  after a rescan).
- Reloading a dev plugin rescans all plugins, which restarts running
  workers (tens of milliseconds each).
- Memory per plugin stays unmeasured until WebView2 offers an API for it.
