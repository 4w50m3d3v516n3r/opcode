# Changelog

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

| Budget | Result |
|---|---|
| Cold start < 800 ms | median **399 ms**, p95 663 ms over 10 runs (wall clock including process start and exit; first run 435–619 ms across sessions) |
| Release binary | 7.7 MB, static VC runtime (depends only on Windows' own UCRT) |
| Plugin hot reload < 500 ms | **29 ms** |
| Plugin activation | 16–29 ms |

**Tests:** 16 Rust unit tests, 28 UI unit tests (incl. WCAG AA contrast of
bundled themes) and 6 E2E tests (incl. failure paths for an invalid manifest
and a crashing plugin).

**Fixed during M0**
- JSON files with a UTF-8 BOM (written by Windows PowerShell 5.1 and some
  editors) were rejected; plugin manifests and settings now accept them.
- Lock keys (NumLock/CapsLock/ScrollLock) could break a pending key chord.
- Dark theme muted text failed WCAG AA on overlays (4.25:1). It is now 4.9:1.
