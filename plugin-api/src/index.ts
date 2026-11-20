/**
 * @opcode/api — the public plugin API.
 *
 * Plugins export `activate(api, context)` from a single bundled ESM file. The
 * `api` object is created by the host and passed in; plugins never import a
 * runtime module, so they always talk to the host's API version. Import this
 * package for types only: `import type { OpcodeApi } from '@opcode/api'`.
 */

export const API_VERSION = '0.1.0';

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
}

export interface PluginContext {
  readonly id: string;
  readonly version: string;
  readonly permissions: readonly Permission[];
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
    [other: string]: unknown;
  };
}

export type { ThemeFile, ThemeToken } from './theme-tokens.ts';
