# Writing Opcode plugins

Everything in Opcode is a plugin: languages, toolchains, templates, themes,
panels and commands. This guide covers plugin API **v1**. The full API
reference is in `types/index.ts` (in a plugin workspace) or
`plugin-api/src/index.ts` (in the Opcode repository); the generated API docs
are in `docs/api/README.md`.

## A plugin is a folder

```
my-plugin/
  plugin.json        the manifest (required)
  extension.js       code: one ES module that exports activate() (optional)
  panel.html         a webview panel page (optional)
  grammars/x.json    a syntax grammar (optional)
```

Installed plugins live in `%APPDATA%\Opcode\plugins\<id>\`; plugins being
developed in `%APPDATA%\Opcode\plugins-dev\<id>\`. The folder name must equal
the plugin's `id`.

## The manifest

```json
{
  "$schema": "../../plugin-api/schema/plugin.schema.json",
  "id": "pe-imports",
  "name": "PE Imports",
  "description": "Shows the DLL imports of the current build output.",
  "version": "1.0.0",
  "publisher": "you",
  "engine": "^1.0.0",
  "main": "extension.js",
  "activationEvents": ["onStartupFinished"],
  "permissions": [],
  "contributes": {
    "commands": [
      {
        "id": "pe-imports.refresh",
        "title": "Refresh PE Imports",
        "category": "PE Imports"
      }
    ],
    "panels": [
      {
        "id": "imports",
        "title": "PE Imports",
        "zone": "right",
        "webview": "panel.html"
      }
    ]
  }
}
```

| Field              | Meaning                                                                           |
| ------------------ | --------------------------------------------------------------------------------- |
| `id`               | lowercase letters, digits, `-` and `.`; 2–64 characters; equals the folder name   |
| `version`          | semver                                                                            |
| `engine`           | the plugin API range: `^1.0.0`                                                    |
| `main`             | the code module (omit for contributions-only plugins such as themes or grammars)  |
| `activationEvents` | when `main` runs: `*`, `onStartupFinished`, `onLanguage:<id>`, `onCommand:<id>`   |
| `permissions`      | what the code may do beyond reading IDE state (see below); the user approves them |
| `contributes`      | static contributions, read without running any code                               |

Opcode reads every manifest at startup **without running plugin code**.
Contributions (commands in the Tools menu, keybindings, languages, themes,
panels, templates, toolchains, packages) appear immediately; `main` runs
when an activation event fires (a command declared in `contributes.commands`
activates its plugin when it is first run).

## Code

`main` is **one ES module** without imports (bundle it if you write
TypeScript or use libraries). It exports `activate`, optionally `deactivate`
and `tests`:

```js
// @ts-check
/** @typedef {import('./types/index').OpcodeApi} OpcodeApi */
/** @typedef {import('./types/index').PluginContext} PluginContext */

/** @param {OpcodeApi} api @param {PluginContext} ctx */
export function activate(api, ctx) {
  ctx.subscriptions.push(
    api.commands.registerCommand('pe-imports.refresh', async () => {
      const info = await api.build.getInfo();
      api.log.info('targets', info.targets);
    }),
  );
}

export function deactivate() {}

/** Self-tests, run inside Opcode with the real API ("Run Plugin Tests"). */
export const tests = {
  async 'has a refresh command'(api) {
    const all = await api.commands.getCommands();
    if (!all.some((c) => c.id === 'pe-imports.refresh')) throw new Error('missing command');
  },
};
```

- `api` is passed in; never import a runtime. Everything is async.
- Put disposables (`registerCommand`, providers, listeners, status bar items)
  into `ctx.subscriptions`: they are cleaned up on reload.
- `ctx.baseUrl` is the URL of the plugin folder:
  `await (await fetch(ctx.baseUrl + 'data/table.json')).json()` loads bundled data.
- Each plugin runs in its **own Web Worker**: no DOM, no `window`, no Node.
  A crash restarts the plugin (1 s, 2 s, 4 s, then it stays stopped); it never
  takes the IDE down.

## The API (v1)

| Namespace    | What it does                                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `commands`   | `registerCommand`, `executeCommand` (any command on the Command Bus, e.g. `build.build`), `getCommands`                                                                          |
| `ui`         | notifications, Markdown panels (`setPanelContent`), webview panels (`postMessage`, `onDidReceiveMessage`), `showQuickPick`, `showInputBox`, `createStatusBarItem`, `revealPanel` |
| `editor`     | `getActiveDocument` (text, selection), `onDidChangeCursor`, `replaceSelection`/`setText` (`editor` permission)                                                                   |
| `languages`  | hover and completion providers, `setDiagnostics`/`clearDiagnostics` (Problems panel and squiggles)                                                                               |
| `workspace`  | `getRootPath`, `readFile`/`writeFile` (`fs:project` or `fs:any`), `listFiles` (`fs:project`), `openFile`, `onDidSaveFile`                                                        |
| `build`      | `getInfo` (targets and their `.exe`/`.dll`), `run`, `onDidFinish`, `getPeInfo` (imports, exports, sections, symbols)                                                             |
| `debug`      | `getState` (stack, registers, disassembly), `onDidStop` — `debug` permission                                                                                                     |
| `tasks`      | `run` a program and get its output (`process:spawn`), `withProgress`                                                                                                             |
| `network`    | `fetch` over HTTPS (`network`)                                                                                                                                                   |
| `storage`    | per-plugin key/value storage that survives restarts                                                                                                                              |
| `settings`   | read/update settings, `onDidChange`; declare your own in `contributes.configuration`                                                                                             |
| `toolchains` | the active toolchain's tools (gcc, nasm, objdump, ...)                                                                                                                           |
| `themes`     | the active theme's kind and colours, `onDidChange`                                                                                                                               |
| `templates`  | list project templates                                                                                                                                                           |
| `packages`   | search MSYS2 and vcpkg                                                                                                                                                           |
| `log`        | `info`/`warn`/`error` into the plugin's Output channel ("Plugins: Show Plugin Log")                                                                                              |

## Permissions

| Permission      | Allows                                                              |
| --------------- | ------------------------------------------------------------------- |
| `fs:project`    | `workspace.readFile/writeFile/listFiles` inside the open folder     |
| `fs:any`        | reading and writing any file                                        |
| `process:spawn` | `tasks.run`                                                         |
| `network`       | `network.fetch` (workers cannot reach the network at all otherwise) |
| `debug`         | `debug.getState`, `debug.onDidStop`                                 |
| `editor`        | `editor.replaceSelection`, `editor.setText`                         |

Declare only what you need. The user sees the list and approves it before
the plugin's code first runs; a new version that asks for more needs a new
approval. Calls without the permission fail with
`permission '<name>' is required for <method>`.

## Contribution points

**commands, keybindings**

```json
"commands": [{ "id": "x.hello", "title": "Say Hello", "category": "X" }],
"keybindings": [{ "command": "x.hello", "key": "ctrl+alt+h" }]
```

**configuration** — settings shown in Settings, read with `api.settings.get`:

```json
"configuration": { "title": "X", "properties": { "x.path": { "type": "string", "default": "", "description": "…" } } }
```

**panels** — `zone`: `left`, `right`, `bottom` or `center`.

- Markdown: omit `webview`; set the content with `api.ui.setPanelContent(id, markdown)`.
- Webview: `"webview": "panel.html"`. The page runs in a sandboxed iframe
  (scripts allowed; no access to Opcode, no network, no forms). Talk to it by
  messages:

```js
// extension.js
api.ui.postMessage('imports', { type: 'data', rows });
ctx.subscriptions.push(
  api.ui.onDidReceiveMessage('imports', (m) => {
    /* from the page */
  }),
);
```

```html
<!-- panel.html: inline <script> and <style> are allowed -->
<script>
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (m.type === "opcode:theme") applyTheme(m.colors, m.kind); // sent on load and on theme change
    if (m.type === "data") render(m.rows);
  });
  window.parent.postMessage({ type: "ready" }, "*");
</script>
```

Theme colours (`m.colors`) use Opcode's token names, e.g.
`surface.0`, `text.primary`, `text.muted`, `accent.base`, `border.subtle`,
`diag.error` (see `types/theme-tokens.ts`). Map them to CSS variables.

**languages and grammars**

```json
"languages": [{ "id": "ca65", "aliases": ["ca65", "6502"], "extensions": [".s65", ".ca65"], "lineComment": ";" }],
"grammars": [{ "language": "ca65", "path": "grammars/ca65.json" }]
```

Grammars are [Monarch](https://microsoft.github.io/monaco-editor/monarch.html)
definitions in JSON. Regular expressions are strings (`"[a-z]+"`); use
`"@keywords"` style references to keyword lists. Token names that themes
colour (a `tokenPostfix` such as `".ca65"` is fine):

- general: `comment`, `keyword`, `keyword.directive`, `string`,
  `string.escape`, `number`, `type`, `identifier`, `delimiter`, `operator`,
  `macro`, `annotation`
- assembly: `label`, `directive`, `mnemonic.data`, `mnemonic.arith`,
  `mnemonic.control`, `mnemonic.simd`, `mnemonic.system`, `register.gp`,
  `register.simd`, `register.segment`, `register.special`, `immediate`,
  `memory`, `sizeSuffix`, `sigil`

`plugins/lang-nasm/grammars/nasm.json` is a complete example. Changing the
grammar and reloading the plugin applies it at once.

**languageServers** — start an LSP server for languages:

```json
"languageServers": [{ "id": "x-ls", "languages": ["x"], "command": "x-language-server", "args": ["--stdio"] }]
```

**toolchains, templates, packages** — declarative contributions used by the
toolchain setup, New Project and the Packages panel; see the bundled
`toolchain-nasm`, `templates-asm` and `packages-essentials` plugins.

**themes** — `"themes": [{ "id": "x-dark", "label": "X Dark", "kind": "dark", "path": "themes/x.json" }]`.

## Building and running external tools

```js
const r = await api.tasks.run({
  title: 'cc65',
  program: 'cl65',
  args: ['-t', 'c64', file],
  cwd: root,
});
if (r.code !== 0) api.languages.setDiagnostics(file, parseErrors(r.stderr));
```

`tasks.run` writes the command and its output to the plugin's Output
channel and shows progress; it needs `process:spawn`. Programs are found on
PATH unless you pass an absolute path; let users configure the path with a
setting.

## Developing

- **New Plugin with Claude** (Plugins panel) creates a workspace in
  `plugins-dev` and lets Claude Code build the plugin there.
- By hand: create the folder in `%APPDATA%\Opcode\plugins-dev\`, then
  **Plugins: Rescan**; edit, then **Plugins: Reload Plugin** (hot reload,
  no restart). **Plugins: Show Plugin Log** shows `api.log` output and errors.
- **Plugins: Run Plugin Tests** runs your `tests` export.
- **Plugins: Bisect** finds the plugin behind a problem by disabling half of
  them at a time.

With Claude Code, Opcode's MCP tools do the same: `plugin_validate`,
`plugin_load`, `plugin_reload`, `plugin_logs`, `run_plugin_tests`.

## Distribution

A plugin ships as an `.opx` file (a zip of the folder, optionally signed):

```
opcode.exe --new-plugin-key my.key                       # once; prints your public key
opcode.exe --pack-plugin path\to\my-plugin my-plugin-1.0.0.opx my.key "Your Name"
```

Users install it with **Plugins: Install Plugin from File / URL / Git
Repository**. A signature by a key in their `plugins.trustedPublishers`
setting shows as verified; unsigned packages install after a warning; a
package whose files changed after signing is refused.

## Versioning

The API follows semver. `engine: "^1.0.0"` keeps working for all 1.x
releases. Plugins written for API 0.2 still load and are marked as using a
deprecated API in the Plugin Manager.
