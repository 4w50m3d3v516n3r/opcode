# ADR-003: Plugin isolation and loading

Status: Accepted (M0 implements logic workers; UI iframes and sidecars at M6)

## Context

Spec: everything is a plugin; plugins run in isolated Web Workers (logic) and
sandboxed iframes (UI), optionally sidecar processes for native code; hot reload
< 500 ms; startup must not execute plugin code.

## Decision

**Discovery (Rust, no plugin code runs).** The core scans bundled and user
plugin folders, parses `plugin.json`, validates it against
`plugin-api/schema/plugin.schema.json` and the API `engine` range, and
registers static contributions (commands, keybindings, themes, configuration
schema). Invalid manifests are reported in the Plugin log and skipped; they
never block startup.

**Serving files.** Plugin files are served by a custom URI scheme,
`opcode-plugin://<id>/<path>`, registered in Rust. It resolves only inside that
plugin's folder (path traversal rejected) and never serves anything else on
disk. The asset protocol stays disabled.

**Logic isolation = one dedicated Web Worker per plugin.**

- WebView2 only allows same-origin worker scripts, so the worker is our own
  bootstrap module (bundled with the UI). The bootstrap fetches the plugin's
  `main` and imports it as a `blob:` module.
- Plugins ship **one bundled ESM file** (`export function activate(api, ctx)`,
  optional `deactivate`). Relative imports are not supported; the plugin
  template bundles with esbuild. This is the price of the blob import and it
  keeps loading to one fetch.
- The API object is passed into `activate`, not imported, so a plugin always
  uses the host's API version. Typings come from `@opcode/api`.
- Workers have no Tauri IPC. All calls go over a typed `postMessage` RPC to the
  PluginHost, which checks the plugin's granted **permissions** before
  forwarding anything to the core.
- Crash handling: an uncaught error or a worker `error` event marks the plugin
  as crashed, unregisters its handlers, notifies the user (non-blocking), and
  restarts with exponential backoff (1 s, 2 s, 4 s; give up after 3 failures in
  60 s).
- Hot reload = `deactivate()` (with a 200 ms deadline) → `terminate()` → drop
  registrations → start a new worker. No webview reload.

**UI isolation (M6).** Plugin panels are `<iframe sandbox="allow-scripts">`
without `allow-same-origin`, served from `opcode-plugin://`, talking to their
worker through the host via `postMessage`.

**Native plugins (M6).** Sidecar processes speaking JSON-RPC over stdio,
spawned and supervised by the core inside a Job Object, with the same
permission model.

**Permissions.** `fs:project`, `fs:any`, `process:spawn`, `network`, `debug`,
`editor`. Bundled plugins are trusted and auto-granted. Third-party plugins get
an approval prompt before first activation (M6). Grants are stored per plugin id
and version range. Note: a Worker can still call `fetch()`. The `network`
permission is enforced through the worker's CSP (`connect-src 'none'` unless
granted). Before M6 this needs a check that WebView2 applies a separate CSP to
blob workers; if it does not, we override `fetch` in the bootstrap, which is
weaker, and we document that.

## Consequences

- Startup cost of plugins is reading JSON. Activation cost is one worker spawn
  (~5–15 ms) + one fetch.
- Plugins cannot share code by relative import; they bundle. The scaffold makes
  this invisible.
- A plugin can still block its own worker, but never the UI thread.
