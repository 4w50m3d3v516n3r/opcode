# Opcode plugin API reference

API version **1.0.0**. Generated from `plugin-api/src/index.ts` by
`scripts/gen-api-docs.mjs`; do not edit by hand. The guide is
[`docs/PLUGIN_GUIDE.md`](../PLUGIN_GUIDE.md).

## Namespaces

### `CommandsApi`

- `registerCommand(id: string, handler: CommandHandler): Disposable`
  Register the handler for a command. Commands should also be declared in
  `contributes.commands` so they appear before the plugin activates.
- `executeCommand<T = unknown>(id: string, args?: unknown): Promise<T>`
- `getCommands(): Promise<CommandInfo[]>`

### `UiApi`

- `showNotification(notification: Notification): void`
- `setPanelContent(panelId: string, markdown: string): void`
  Set the Markdown content of a Markdown panel declared in `contributes.panels`.
- `revealPanel(panelId: string): void`
  Show (and focus) a panel declared in `contributes.panels`.
- `postMessage(panelId: string, message: unknown): void`
  Send a message to a webview panel (`contributes.panels[].webview`). The
  page receives it as a `message` event: `window.addEventListener('message', e => e.data)`.
  Messages sent before the page loaded are queued.
- `onDidReceiveMessage(panelId: string, listener: (message: unknown) => void): Disposable`
  Messages the webview page sent with `window.parent.postMessage(data, '*')`.
- `showQuickPick(items: (string | QuickPickItem)[], options?: { placeholder?: string }): Promise<string | undefined>`
  Resolves with the picked item's id, or `undefined` when dismissed.
- `showInputBox(options: { prompt: string; value?: string }): Promise<string | undefined>`
  Resolves with the entered text, or `undefined` when dismissed.
- `createStatusBarItem(options: StatusBarItemOptions): StatusBarItem`

### `LanguagesApi`

- `registerHoverProvider(languageId: string | string[], provider: HoverProvider): Disposable`
- `registerCompletionProvider(languageId: string | string[], provider: CompletionProvider): Disposable`
- `setDiagnostics(path: string, diagnostics: Diagnostic[]): void`
  Replace this plugin's problems for a file (shown in the editor and the Problems panel).
- `clearDiagnostics(): void`
  Remove all problems this plugin reported.

### `EditorApi`

- `onDidChangeCursor(listener: (e: CursorEvent) => void): Disposable`
  Fires (debounced) when the cursor moves in the active editor.
- `getActiveDocument(): Promise<ActiveDocument | null>`
- `replaceSelection(text: string): Promise<void>`
  Replace the selection in the active editor (needs the `editor` permission).
- `setText(text: string): Promise<void>`
  Replace the whole text of the active editor as one undoable edit (needs `editor`).

### `SettingsApi`

- `get<T = unknown>(key: string): Promise<T | undefined>`
- `update(key: string, value: unknown): Promise<void>`
  Set a user setting; `undefined` resets it to its default.
- `onDidChange(listener: (keys: string[]) => void): Disposable`

### `WorkspaceApi`

- `getRootPath(): Promise<string | null>`
  The open folder, or `null`.
- `readFile(path: string): Promise<string>`
  UTF-8 text of a file (absolute, or relative to the folder). Needs `fs:project` (inside the folder) or `fs:any`.
- `writeFile(path: string, text: string): Promise<void>`
  Create or replace a file. Needs `fs:project` (inside the folder) or `fs:any`.
- `listFiles(options?: { glob?: string; max?: number }): Promise<string[]>`
  Files in the open folder (relative, `/`-separated; .gitignore respected). Needs `fs:project`.
- `openFile(path: string, line?: number): Promise<void>`
  Open a file in an editor, optionally at a 1-based line.
- `onDidSaveFile(listener: (path: string) => void): Disposable`

### `BuildApi`

- `getInfo(): Promise<BuildInfo>`
- `run(action?: 'build' | 'rebuild' | 'clean' | 'configure'): Promise<BuildResult>`
  Run a build action and wait for it.
- `onDidFinish(listener: (result: BuildResult) => void): Disposable`
- `getPeInfo(file: string): Promise<PeInfo>`
  Headers, sections, imports, exports and symbols of an `.exe`, `.dll` or object file (objdump/nm).

### `DebugApi`

Needs the `debug` permission.

- `getState(): Promise<DebugState>`
- `onDidStop(listener: (state: DebugState) => void): Disposable`

### `TasksApi`

- `run(task: TaskOptions): Promise<ProcessResult>`
  Run a program and wait for it. Needs `process:spawn`.
- `withProgress<T>(title: string, work: (report: (message: string) => void) => Promise<T>): Promise<T>`
  Show progress in the task center while `work` runs.

### `NetworkApi`

Needs `network`. HTTPS only; the request goes through the IDE (workers cannot reach the network).

- `fetch( url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }, ): Promise<{ status: number; body: string }>`

### `StorageApi`

Per-plugin key/value storage that survives restarts (JSON values, 8 MB in all).

- `get<T = unknown>(key: string): Promise<T | undefined>`
- `set(key: string, value: unknown): Promise<void>`
- `delete(key: string): Promise<void>`

### `ToolchainsApi`

- `getActive(): Promise<ToolchainInfo>`
  The validated toolchain of the active architecture.

### `ThemesApi`

- `getActive(): Promise<ThemeInfo>`
- `onDidChange(listener: (theme: ThemeInfo) => void): Disposable`

### `TemplatesApi`

- `list(): Promise<{ id: string; name: string; category: string; description: string }[]>`
  Project templates from all plugins (`contributes.templates`).

### `PackagesApi`

- `search( query: string, ): Promise<{ source: string; package: string; name: string; version: string; description: string }[]>`
  Search MSYS2 and vcpkg (`contributes.packages` adds curated entries).

### `LogApi`

- `info(...args: unknown[]): void`
- `warn(...args: unknown[]): void`
- `error(...args: unknown[]): void`

### `OpcodeApi`

- `readonly version: string`
- `readonly commands: CommandsApi`
- `readonly ui: UiApi`
- `readonly settings: SettingsApi`
- `readonly log: LogApi`
- `readonly languages: LanguagesApi`
- `readonly editor: EditorApi`
- `readonly workspace: WorkspaceApi`
- `readonly build: BuildApi`
- `readonly debug: DebugApi`
- `readonly tasks: TasksApi`
- `readonly network: NetworkApi`
- `readonly storage: StorageApi`
- `readonly toolchains: ToolchainsApi`
- `readonly themes: ThemesApi`
- `readonly templates: TemplatesApi`
- `readonly packages: PackagesApi`

## Types

### `Disposable`

- `dispose(): void`

### `Severity`

```ts
type Severity = 'info' | 'success' | 'warning' | 'error';
```

### `Permission`

What a plugin may do beyond reading IDE state. Declared in `plugin.json`
(`permissions`) and approved by the user before the first activation.

- `fs:project` — read and write files inside the open folder ()
- `fs:any` — read and write any file
- `process:spawn` — run programs ()
- `network` — HTTPS requests (); workers cannot reach the network otherwise
- `debug` — read the debugger's state ()
- `editor` — change the active editor's text

```ts
type Permission = 'fs:project' | 'fs:any' | 'process:spawn' | 'network' | 'debug' | 'editor';
```

### `CommandOwner`

```ts
type CommandOwner = { kind: 'core' } | { kind: 'webview' } | { kind: 'plugin'; plugin: string };
```

### `CommandInfo`

- `id: string`
- `title: string`
- `category?: string`
- `description?: string`
- `argsSchema?: unknown`
- `owner: CommandOwner`

### `CommandHandler`

```ts
type CommandHandler = (args: unknown) => unknown | Promise<unknown>;
```

### `Notification`

- `message: string`
- `detail?: string`
- `severity?: Severity`

### `QuickPickItem`

- `id: string`
  Returned when picked.
- `label: string`
- `description?: string`

### `StatusBarItemOptions`

- `id: string`
  Unique within the plugin.
- `text: string`
- `tooltip?: string`
- `command?: string`
  Command run on click.
- `alignment?: 'left' | 'right'`
  Default: `right`.

### `StatusBarItem`

- `update(patch: Partial<Omit<StatusBarItemOptions, 'id'>>): void`

### `Position`

1-based line and column, like the editor UI.

- `line: number`
- `column: number`

### `Range`

- `startLine: number`
- `startColumn: number`
- `endLine: number`
- `endColumn: number`

### `TextDocument`

- `readonly uri: string`
- `readonly path: string`
- `readonly languageId: string`
- `readonly version: number`
- `getText(): string`
- `lineAt(line: number): string`
  Text of a 1-based line, without the line break.
- `readonly lineCount: number`

### `HoverResult`

- `contents: string[]`
  Markdown blocks, shown in order.
- `range?: Range`

### `CompletionKind`

```ts
type CompletionKind = | 'keyword' | 'function' | 'variable' | 'constant' | 'snippet' | 'text' | 'operator' | 'module' | 'property' | 'enum';
```

### `CompletionItem`

- `label: string`
- `kind?: CompletionKind`
- `detail?: string`
  Short text shown next to the label.
- `documentation?: string`
  Markdown shown in the details pane.
- `insertText?: string`
- `snippet?: boolean`
  `insertText` uses snippet syntax (`${1:name}`).
- `sortText?: string`
- `filterText?: string`

### `HoverProvider`

- `provideHover(document: TextDocument, position: Position): HoverResult | null | Promise<HoverResult | null>`

### `CompletionProvider`

- `triggerCharacters?: string[]`
- `provideCompletionItems(document: TextDocument, position: Position): CompletionItem[] | Promise<CompletionItem[]>`

### `CursorEvent`

- `uri: string`
- `path: string`
- `languageId: string`
- `position: Position`
- `lineText: string`
- `word?: string`
  The word under the cursor, if any.

### `ActiveDocument`

- `uri: string`
- `path: string`
- `languageId: string`
- `text: string`
- `selection: Range`
- `selectedText: string`

### `Diagnostic`

- `range: Range`
- `severity: 'error' | 'warning' | 'info' | 'hint'`
- `message: string`
- `source?: string`
  Shown as the problem's source; default: the plugin's name.
- `code?: string`

### `BuildTarget`

- `name: string`
- `kind: string`
  `EXECUTABLE`, `STATIC_LIBRARY`, `SHARED_LIBRARY`, ...
- `output: string | null`
  The built file (`.exe`/`.dll`), when known.

### `BuildInfo`

- `projectRoot: string | null`
- `kind: string`
  `cmake`, `makefile` or `none`.
- `arch: string`
- `config: string`
- `configured: boolean`
- `targets: BuildTarget[]`

### `BuildResult`

- `ok: boolean`
- `errors: number`
- `warnings: number`
- `durationMs: number`
- `program: string | null`
  A program built by a quick (single-file) build.

### `PeInfo`

- `file: string`
- `headers: [string, string][]`
- `sections: { name: string; size: number; vma: string; fileOffset: number; flags: string }[]`
- `imports: { dll: string; functions: string[] }[]`
- `exports: string[]`
- `symbols: { address: string; kind: string; name: string }[]`

### `DebugFrame`

- `name: string`
- `path?: string`
- `line?: number`
- `address?: string`
  Instruction pointer of the frame, hex.

### `DebugInstruction`

- `address: string`
- `instruction: string`
- `symbol?: string`

### `DebugState`

- `status: 'idle' | 'starting' | 'running' | 'stopped' | 'terminated'`
- `stopReason: string | null`
  `breakpoint`, `step`, `exception`, ... when stopped.
- `arch: string`
- `frames: DebugFrame[]`
- `registers: Record<string, string>`
  General-purpose registers of the selected frame (name → hex), when stopped.
- `disassembly: DebugInstruction[]`
  Instructions around the instruction pointer, when stopped.

### `ProcessResult`

- `code: number | null`
  `null` when the process was killed.
- `stdout: string`
- `stderr: string`
- `durationMs: number`

### `TaskOptions`

- `title?: string`
  Shown in the task center and the plugin's Output channel.
- `program: string`
  A program on PATH or an absolute path.
- `args?: string[]`
- `cwd?: string`
- `timeoutMs?: number`
  Default 120000.
- `showOutput?: boolean`
  Write the command and its output to the plugin's Output channel (default true).

### `ToolchainInfo`

- `arch: string`
- `ready: boolean`
  The validated environment for this architecture is ready.
- `tools: Record<string, string>`
  Tool id → executable (gcc, g++, gdb, nasm, as, objdump, cmake, ...).

### `ThemeInfo`

- `id: string`
- `kind: 'dark' | 'light' | 'high-contrast'`
- `colors: Record<string, string>`
  Theme tokens (`editor.background`, `accent.base`, ...) → CSS colour.

### `PluginContext`

- `readonly id: string`
- `readonly version: string`
- `readonly permissions: readonly Permission[]`
- `readonly baseUrl: string`
  Base URL of the plugin's folder; `fetch(ctx.baseUrl + 'data/x.json')` loads bundled data.
- `readonly subscriptions: Disposable[]`
  Disposed automatically when the plugin is deactivated or reloaded.

### `PluginTest`

A self-test: throw (or reject) to fail. Run by "Run Plugin Tests" and the `run_plugin_tests` MCP tool.

```ts
type PluginTest = (api: OpcodeApi, context: PluginContext) => void | Promise<void>;
```

### `PluginModule`

- `activate(api: OpcodeApi, context: PluginContext): void | Promise<void>`
- `deactivate?(): void | Promise<void>`
- `tests?: Record<string, PluginTest>`
  Named self-tests, run inside the IDE against the real API after activation.

### `TestResult`

- `name: string`
- `ok: boolean`
- `error?: string`
- `durationMs: number`

### `CommandContribution`

- `id: string`
- `title: string`
- `category?: string`
- `description?: string`
- `argsSchema?: unknown`

### `KeybindingContribution`

- `command: string`
- `key: string`
- `when?: string`
- `args?: unknown`

### `ThemeContribution`

- `id: string`
- `label: string`
- `kind: 'dark' | 'light' | 'high-contrast'`
- `path: string`

### `ConfigurationContribution`

- `title?: string`
- `properties: Record<string, SettingSchema>`

### `SettingSchema`

- `type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array'`
- `enum?: unknown[]`
- `default?: unknown`
- `description?: string`
- `minimum?: number`
- `maximum?: number`
- `'x-hidden'?: boolean`

### `PluginManifest`

- `id: string`
- `name: string`
- `version: string`
- `engine: string`
- `description?: string`
- `publisher?: string`
- `main?: string`
- `ui?: string`
- `activationEvents: string[]`
- `permissions: Permission[]`
- `dependencies: Record<string, string>`
- `contributes: { commands: CommandContribution[]; keybindings: KeybindingContribution[]; themes: ThemeContribution[]; configuration?: ConfigurationContribution; languages?: LanguageContribution[]; grammars?: GrammarContribution[]; languageServers?: LanguageServerContribution[]; panels?: PanelContribution[]; [other: string]: unknown; }`

### `LanguageContribution`

- `id: string`
- `aliases?: string[]`
- `extensions?: string[]`
- `filenames?: string[]`
- `lineComment?: string`
- `blockComment?: [string, string]`
- `brackets?: [string, string][]`
- `wordPattern?: string`

### `GrammarContribution`

- `language: string`
- `path: string`
- `builtin?: string`

### `LanguageServerContribution`

- `id: string`
- `name?: string`
- `languages: string[]`
- `command: string`
- `args?: string[]`
- `searchPaths?: string[]`
- `pathSetting?: string`
- `initializationOptions?: unknown`
- `installHint?: string`
- `disabledFeatures?: string[]`

### `PanelContribution`

- `id: string`
- `title: string`
- `icon?: string`
- `zone?: 'left' | 'right' | 'bottom' | 'center'`
- `webview?: string`
  An HTML page in the plugin folder, shown in a sandboxed iframe (scripts
  allowed, no same-origin access). Without it the panel shows Markdown
  set with `api.ui.setPanelContent`. The page receives the theme as a
  message `{ type: 'opcode:theme', kind, colors }` on load and on change.
