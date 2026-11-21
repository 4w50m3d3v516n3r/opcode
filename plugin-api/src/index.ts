/**
 * @opcode/api — the public plugin API.
 *
 * Plugins export `activate(api, context)` from a single bundled ESM file. The
 * `api` object is created by the host and passed in; plugins never import a
 * runtime module, so they always talk to the host's API version. Import this
 * package for types only: `import type { OpcodeApi } from '@opcode/api'`.
 */

export const API_VERSION = '0.2.0';

export interface Disposable {
  dispose(): void;
}

export type Severity = 'info' | 'success' | 'warning' | 'error';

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

export interface UiApi {
  showNotification(notification: Notification): void;
  /** Set the Markdown content of a panel declared in `contributes.panels`. */
  setPanelContent(panelId: string, markdown: string): void;
  /** Show (and focus) a panel declared in `contributes.panels`. */
  revealPanel(panelId: string): void;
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

export interface SettingsApi {
  get<T = unknown>(key: string): Promise<T | undefined>;
  /** Set a user setting; `undefined` resets it to its default. */
  update(key: string, value: unknown): Promise<void>;
  onDidChange(listener: (keys: string[]) => void): Disposable;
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

export interface PluginModule {
  activate(api: OpcodeApi, context: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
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
}

export type { ThemeFile, ThemeToken } from './theme-tokens.ts';
