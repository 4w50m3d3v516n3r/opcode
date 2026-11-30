/**
 * @opcode/api — the public plugin API, version 1.
 *
 * Plugins export `activate(api, context)` from a single ESM file. The `api`
 * object is created by the host and passed in; plugins never import a
 * runtime module, so they always talk to the host's API version. Import this
 * package for types only: `import type { OpcodeApi } from '@opcode/api'`.
 *
 * Every plugin runs in its own Web Worker without direct access to the IDE,
 * the file system or the network. Calls that need more than reading IDE
 * state require a permission declared in `plugin.json` and approved by the
 * user (see {@link Permission}).
 *
 * Versioning: `engine: "^1.0.0"` in plugin.json. Plugins written for 0.2
 * still load (v1 is a superset) and are flagged as deprecated.
 */

export const API_VERSION = '1.0.0';

export interface Disposable {
  dispose(): void;
}

export type Severity = 'info' | 'success' | 'warning' | 'error';

/**
 * What a plugin may do beyond reading IDE state. Declared in `plugin.json`
 * (`permissions`) and approved by the user before the first activation.
 *
 * - `fs:project` — read and write files inside the open folder ({@link WorkspaceApi})
 * - `fs:any` — read and write any file
 * - `process:spawn` — run programs ({@link TasksApi.run})
 * - `network` — HTTPS requests ({@link NetworkApi.fetch}); workers cannot reach the network otherwise
 * - `debug` — read the debugger's state ({@link DebugApi})
 * - `editor` — change the active editor's text
 */
export type Permission = 'fs:project' | 'fs:any' | 'process:spawn' | 'network' | 'debug' | 'editor';

export type CommandOwner = { kind: 'core' } | { kind: 'webview' } | { kind: 'plugin'; plugin: string };

export interface CommandInfo {
  id: string;
  title: string;
  category?: string;
  description?: string;
  argsSchema?: unknown;
  owner: CommandOwner;
}

export type CommandHandler = (args: unknown) => unknown | Promise<unknown>;

export interface Notification {
  message: string;
  detail?: string;
  severity?: Severity;
}

export interface CommandsApi {
  /** Register the handler for a command. Commands should also be declared in
   *  `contributes.commands` so they appear before the plugin activates. */
  registerCommand(id: string, handler: CommandHandler): Disposable;
  executeCommand<T = unknown>(id: string, args?: unknown): Promise<T>;
  getCommands(): Promise<CommandInfo[]>;
}

export interface QuickPickItem {
  /** Returned when picked. */
  id: string;
  label: string;
  description?: string;
}

export interface StatusBarItemOptions {
  /** Unique within the plugin. */
  id: string;
  text: string;
  tooltip?: string;
  /** Command run on click. */
  command?: string;
  /** Default: `right`. */
  alignment?: 'left' | 'right';
}

export interface StatusBarItem extends Disposable {
  update(patch: Partial<Omit<StatusBarItemOptions, 'id'>>): void;
}

export interface UiApi {
  showNotification(notification: Notification): void;
  /** Set the Markdown content of a Markdown panel declared in `contributes.panels`. */
  setPanelContent(panelId: string, markdown: string): void;
  /** Show (and focus) a panel declared in `contributes.panels`. */
  revealPanel(panelId: string): void;
  /**
   * Send a message to a webview panel (`contributes.panels[].webview`). The
   * page receives it as a `message` event: `window.addEventListener('message', e => e.data)`.
   * Messages sent before the page loaded are queued.
   */
  postMessage(panelId: string, message: unknown): void;
  /** Messages the webview page sent with `window.parent.postMessage(data, '*')`. */
  onDidReceiveMessage(panelId: string, listener: (message: unknown) => void): Disposable;
  /** Resolves with the picked item's id, or `undefined` when dismissed. */
  showQuickPick(items: (string | QuickPickItem)[], options?: { placeholder?: string }): Promise<string | undefined>;
  /** Resolves with the entered text, or `undefined` when dismissed. */
  showInputBox(options: { prompt: string; value?: string }): Promise<string | undefined>;
  createStatusBarItem(options: StatusBarItemOptions): StatusBarItem;
}

// ---- Editor & languages (v0.2) ---------------------------------------------

/** 1-based line and column, like the editor UI. */
export interface Position {
  line: number;
  column: number;
}

export interface Range {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface TextDocument {
  readonly uri: string;
  readonly path: string;
  readonly languageId: string;
  readonly version: number;
  getText(): string;
  /** Text of a 1-based line, without the line break. */
  lineAt(line: number): string;
  readonly lineCount: number;
}

export interface HoverResult {
  /** Markdown blocks, shown in order. */
  contents: string[];
  range?: Range;
}

export type CompletionKind =
  | 'keyword'
  | 'function'
  | 'variable'
  | 'constant'
  | 'snippet'
  | 'text'
  | 'operator'
  | 'module'
  | 'property'
  | 'enum';

export interface CompletionItem {
  label: string;
  kind?: CompletionKind;
  /** Short text shown next to the label. */
  detail?: string;
  /** Markdown shown in the details pane. */
  documentation?: string;
  insertText?: string;
  /** `insertText` uses snippet syntax (`${1:name}`). */
  snippet?: boolean;
  sortText?: string;
  filterText?: string;
}

export interface HoverProvider {
  provideHover(document: TextDocument, position: Position): HoverResult | null | Promise<HoverResult | null>;
}

export interface CompletionProvider {
  triggerCharacters?: string[];
  provideCompletionItems(document: TextDocument, position: Position): CompletionItem[] | Promise<CompletionItem[]>;
}

export interface LanguagesApi {
  registerHoverProvider(languageId: string | string[], provider: HoverProvider): Disposable;
  registerCompletionProvider(languageId: string | string[], provider: CompletionProvider): Disposable;
  /** Replace this plugin's problems for a file (shown in the editor and the Problems panel). */
  setDiagnostics(path: string, diagnostics: Diagnostic[]): void;
  /** Remove all problems this plugin reported. */
  clearDiagnostics(): void;
}

export interface CursorEvent {
  uri: string;
  path: string;
  languageId: string;
  position: Position;
  lineText: string;
  /** The word under the cursor, if any. */
  word?: string;
}

export interface ActiveDocument {
  uri: string;
  path: string;
  languageId: string;
  text: string;
  selection: Range;
  selectedText: string;
}

export interface EditorApi {
  /** Fires (debounced) when the cursor moves in the active editor. */
  onDidChangeCursor(listener: (e: CursorEvent) => void): Disposable;
  getActiveDocument(): Promise<ActiveDocument | null>;
  /** Replace the selection in the active editor (needs the `editor` permission). */
  replaceSelection(text: string): Promise<void>;
  /** Replace the whole text of the active editor as one undoable edit (needs `editor`). */
  setText(text: string): Promise<void>;
}

export interface Diagnostic {
  range: Range;
  severity: 'error' | 'warning' | 'info' | 'hint';
  message: string;
  /** Shown as the problem's source; default: the plugin's name. */
  source?: string;
  code?: string;
}

export interface SettingsApi {
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** Set a user setting; `undefined` resets it to its default. */
  update(key: string, value: unknown): Promise<void>;
  onDidChange(listener: (keys: string[]) => void): Disposable;
}

// ---- Workspace, build, debug, tasks (v1) ------------------------------------

export interface WorkspaceApi {
  /** The open folder, or `null`. */
  getRootPath(): Promise<string | null>;
  /** UTF-8 text of a file (absolute, or relative to the folder). Needs `fs:project` (inside the folder) or `fs:any`. */
  readFile(path: string): Promise<string>;
  /** Create or replace a file. Needs `fs:project` (inside the folder) or `fs:any`. */
  writeFile(path: string, text: string): Promise<void>;
  /** Files in the open folder (relative, `/`-separated; .gitignore respected). Needs `fs:project`. */
  listFiles(options?: { glob?: string; max?: number }): Promise<string[]>;
  /** Open a file in an editor, optionally at a 1-based line. */
  openFile(path: string, line?: number): Promise<void>;
  onDidSaveFile(listener: (path: string) => void): Disposable;
}

export interface BuildTarget {
  name: string;
  /** `EXECUTABLE`, `STATIC_LIBRARY`, `SHARED_LIBRARY`, ... */
  kind: string;
  /** The built file (`.exe`/`.dll`), when known. */
  output: string | null;
}

export interface BuildInfo {
  projectRoot: string | null;
  /** `cmake`, `makefile` or `none`. */
  kind: string;
  arch: string;
  config: string;
  configured: boolean;
  targets: BuildTarget[];
}

export interface BuildResult {
  ok: boolean;
  errors: number;
  warnings: number;
  durationMs: number;
  /** A program built by a quick (single-file) build. */
  program: string | null;
}

export interface PeInfo {
  file: string;
  headers: [string, string][];
  sections: { name: string; size: number; vma: string; fileOffset: number; flags: string }[];
  imports: { dll: string; functions: string[] }[];
  exports: string[];
  symbols: { address: string; kind: string; name: string }[];
}

export interface BuildApi {
  getInfo(): Promise<BuildInfo>;
  /** Run a build action and wait for it. */
  run(action?: 'build' | 'rebuild' | 'clean' | 'configure'): Promise<BuildResult>;
  onDidFinish(listener: (result: BuildResult) => void): Disposable;
  /** Headers, sections, imports, exports and symbols of an `.exe`, `.dll` or object file (objdump/nm). */
  getPeInfo(file: string): Promise<PeInfo>;
}

export interface DebugFrame {
  name: string;
  path?: string;
  line?: number;
  /** Instruction pointer of the frame, hex. */
  address?: string;
}

export interface DebugInstruction {
  address: string;
  instruction: string;
  symbol?: string;
}

export interface DebugState {
  status: 'idle' | 'starting' | 'running' | 'stopped' | 'terminated';
  /** `breakpoint`, `step`, `exception`, ... when stopped. */
  stopReason: string | null;
  arch: string;
  frames: DebugFrame[];
  /** General-purpose registers of the selected frame (name → hex), when stopped. */
  registers: Record<string, string>;
  /** Instructions around the instruction pointer, when stopped. */
  disassembly: DebugInstruction[];
}

/** Needs the `debug` permission. */
export interface DebugApi {
  getState(): Promise<DebugState>;
  onDidStop(listener: (state: DebugState) => void): Disposable;
}

export interface ProcessResult {
  /** `null` when the process was killed. */
  code: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface TaskOptions {
  /** Shown in the task center and the plugin's Output channel. */
  title?: string;
  /** A program on PATH or an absolute path. */
  program: string;
  args?: string[];
  cwd?: string;
  /** Default 120000. */
  timeoutMs?: number;
  /** Write the command and its output to the plugin's Output channel (default true). */
  showOutput?: boolean;
}

export interface TasksApi {
  /** Run a program and wait for it. Needs `process:spawn`. */
  run(task: TaskOptions): Promise<ProcessResult>;
  /** Show progress in the task center while `work` runs. */
  withProgress<T>(title: string, work: (report: (message: string) => void) => Promise<T>): Promise<T>;
}

/** Needs `network`. HTTPS only; the request goes through the IDE (workers cannot reach the network). */
export interface NetworkApi {
  fetch(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; body: string }>;
}

/** Per-plugin key/value storage that survives restarts (JSON values, 8 MB in all). */
export interface StorageApi {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ToolchainInfo {
  arch: string;
  /** The validated environment for this architecture is ready. */
  ready: boolean;
  /** Tool id → executable (gcc, g++, gdb, nasm, as, objdump, cmake, ...). */
  tools: Record<string, string>;
}

export interface ToolchainsApi {
  /** The validated toolchain of the active architecture. */
  getActive(): Promise<ToolchainInfo>;
}

export interface ThemeInfo {
  id: string;
  kind: 'dark' | 'light' | 'high-contrast';
  /** Theme tokens (`editor.background`, `accent.base`, ...) → CSS colour. */
  colors: Record<string, string>;
}

export interface ThemesApi {
  getActive(): Promise<ThemeInfo>;
  onDidChange(listener: (theme: ThemeInfo) => void): Disposable;
}

export interface TemplatesApi {
  /** Project templates from all plugins (`contributes.templates`). */
  list(): Promise<{ id: string; name: string; category: string; description: string }[]>;
}

export interface PackagesApi {
  /** Search MSYS2 and vcpkg (`contributes.packages` adds curated entries). */
  search(
    query: string,
  ): Promise<{ source: string; package: string; name: string; version: string; description: string }[]>;
}

export interface LogApi {
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface OpcodeApi {
  readonly version: string;
  readonly commands: CommandsApi;
  readonly ui: UiApi;
  readonly settings: SettingsApi;
  readonly log: LogApi;
  readonly languages: LanguagesApi;
  readonly editor: EditorApi;
  readonly workspace: WorkspaceApi;
  readonly build: BuildApi;
  readonly debug: DebugApi;
  readonly tasks: TasksApi;
  readonly network: NetworkApi;
  readonly storage: StorageApi;
  readonly toolchains: ToolchainsApi;
  readonly themes: ThemesApi;
  readonly templates: TemplatesApi;
  readonly packages: PackagesApi;
}

export interface PluginContext {
  readonly id: string;
  readonly version: string;
  readonly permissions: readonly Permission[];
  /** Base URL of the plugin's folder; `fetch(ctx.baseUrl + 'data/x.json')` loads bundled data. */
  readonly baseUrl: string;
  /** Disposed automatically when the plugin is deactivated or reloaded. */
  readonly subscriptions: Disposable[];
}

/** A self-test: throw (or reject) to fail. Run by "Run Plugin Tests" and the `run_plugin_tests` MCP tool. */
export type PluginTest = (api: OpcodeApi, context: PluginContext) => void | Promise<void>;

export interface PluginModule {
  activate(api: OpcodeApi, context: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
  /** Named self-tests, run inside the IDE against the real API after activation. */
  tests?: Record<string, PluginTest>;
}

export interface TestResult {
  name: string;
  ok: boolean;
  error?: string;
  durationMs: number;
}

// ---- Manifest (plugin.json) -------------------------------------------------

export interface CommandContribution {
  id: string;
  title: string;
  category?: string;
  description?: string;
  argsSchema?: unknown;
}

export interface KeybindingContribution {
  command: string;
  key: string;
  when?: string;
  args?: unknown;
}

export interface ThemeContribution {
  id: string;
  label: string;
  kind: 'dark' | 'light' | 'high-contrast';
  path: string;
}

export interface ConfigurationContribution {
  title?: string;
  properties: Record<string, SettingSchema>;
}

export interface SettingSchema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array';
  enum?: unknown[];
  default?: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
  'x-hidden'?: boolean;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  engine: string;
  description?: string;
  publisher?: string;
  main?: string;
  ui?: string;
  activationEvents: string[];
  permissions: Permission[];
  dependencies: Record<string, string>;
  contributes: {
    commands: CommandContribution[];
    keybindings: KeybindingContribution[];
    themes: ThemeContribution[];
    configuration?: ConfigurationContribution;
    languages?: LanguageContribution[];
    grammars?: GrammarContribution[];
    languageServers?: LanguageServerContribution[];
    panels?: PanelContribution[];
    [other: string]: unknown;
  };
}

export interface LanguageContribution {
  id: string;
  aliases?: string[];
  extensions?: string[];
  filenames?: string[];
  lineComment?: string;
  blockComment?: [string, string];
  brackets?: [string, string][];
  wordPattern?: string;
}

export interface GrammarContribution {
  language: string;
  path: string;
  builtin?: string;
}

export interface LanguageServerContribution {
  id: string;
  name?: string;
  languages: string[];
  command: string;
  args?: string[];
  searchPaths?: string[];
  pathSetting?: string;
  initializationOptions?: unknown;
  installHint?: string;
  disabledFeatures?: string[];
}

export interface PanelContribution {
  id: string;
  title: string;
  icon?: string;
  zone?: 'left' | 'right' | 'bottom' | 'center';
  /**
   * An HTML page in the plugin folder, shown in a sandboxed iframe (scripts
   * allowed, no same-origin access). Without it the panel shows Markdown
   * set with `api.ui.setPanelContent`. The page receives the theme as a
   * message `{ type: 'opcode:theme', kind, colors }` on load and on change.
   */
  webview?: string;
}

export type { ThemeFile, ThemeToken } from './theme-tokens.ts';
