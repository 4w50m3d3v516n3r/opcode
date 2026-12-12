/** Typed wrappers around the Rust core's IPC surface (core/opcode-app/src/ipc.rs). */
import type { CommandInfo, PluginManifest, SettingSchema } from '@opcode/api';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface DiscoveredPlugin {
  manifest: PluginManifest;
  dir: string;
  bundled: boolean;
  /** `bundled`, `user` (installed) or `dev` (a plugins-dev workspace). */
  source: 'bundled' | 'user' | 'dev';
  warnings?: string[];
}

export interface Grant {
  version: string;
  permissions: string[];
}

export type SignatureStatus =
  | { status: 'trusted'; publisher: string; key: string }
  | { status: 'untrusted'; publisher: string; key: string }
  | { status: 'unsigned' };

export interface InstallResult {
  needsConfirmation?: 'unsigned';
  id: string;
  name: string;
  version: string;
  permissions: string[];
  signature: SignatureStatus;
  warnings: string[];
}

export interface PluginProblem {
  dir: string;
  plugin: string | null;
  message: string;
}

export interface PluginsPayload {
  plugins: DiscoveredPlugin[];
  problems: PluginProblem[];
}

export interface SettingsPayload {
  values: Record<string, unknown>;
  schema: { type: 'object'; properties: Record<string, SettingSchema> };
  diagnostics: { key: string | null; message: string }[];
}

export interface Bootstrap {
  workspace: { root: string; name: string } | null;
  version: string;
  apiVersion: string;
  bench: boolean;
  paths: { home: string; settingsFile: string; userPlugins: string; bundledPlugins: string };
  settings: SettingsPayload;
  plugins: PluginsPayload;
  commands: CommandInfo[];
}

export interface CommandInvokeEvent {
  callId: number;
  id: string;
  args: unknown;
  owner: CommandInfo['owner'];
}

export interface WorkspaceInfo {
  root: string;
  name: string;
}

export interface FsEntry {
  name: string;
  path: string;
  kind: 'file' | 'dir';
}

export interface SearchQuery {
  pattern: string;
  regex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  include?: string;
  exclude?: string;
}

export interface SearchFile {
  path: string;
  rel: string;
  lines: { line: number; text: string; ranges: [number, number][] }[];
}

export interface SearchSummary {
  files: number;
  matches: number;
  truncated: boolean;
  cancelled: boolean;
}

export interface TerminalSpawnOptions {
  cols: number;
  rows: number;
  /** Shell or program; default: the user's shell. */
  shell?: string;
  args?: string[];
  /** Login shell in the validated MSYS2 environment. */
  msys2?: boolean;
  /** Run with the active toolchain's variables (run profiles). */
  toolchainEnv?: boolean;
  cwd?: string;
  env?: Record<string, string>;
}

export const ipc = {
  workspaceOpen: (path: string) => invoke<WorkspaceInfo>('workspace_open', { path }),
  fsList: (path: string) => invoke<FsEntry[]>('fs_list', { path }),
  /** The real path: links and junctions resolved; unchanged when it cannot be. */
  fsResolve: (path: string) => invoke<string>('fs_resolve', { path }),
  fsRead: (path: string) => invoke<{ text: string; encoding: string }>('fs_read', { path }),
  fsWrite: (path: string, text: string, encoding: string) => invoke<void>('fs_write', { path, text, encoding }),
  fsCreate: (path: string, dir: boolean) => invoke<void>('fs_create', { path, dir }),
  fsRename: (from: string, to: string) => invoke<void>('fs_rename', { from, to }),
  fsDelete: (path: string) => invoke<void>('fs_delete', { path }),
  fsReveal: (path: string) => invoke<void>('fs_reveal', { path }),
  fsWalk: (limit?: number) => invoke<string[]>('fs_walk', { limit: limit ?? null }),
  searchStart: (query: SearchQuery, max?: number) => invoke<number>('search_start', { query, max: max ?? null }),
  searchCancel: (id: number) => invoke<void>('search_cancel', { id }),
  /** C/C++ Format Document through clang-format; null without clang-format. */
  formatDocument: (args: { path: string; text: string; tabSize: number; insertSpaces: boolean; braceStyle: string }) =>
    invoke<string | null>('format_document', { args }),
  terminalSpawn: (opts: TerminalSpawnOptions) =>
    invoke<number>('terminal_spawn', {
      opts: { ...opts, shell: opts.shell ?? null, args: opts.args ?? null, cwd: opts.cwd ?? null },
    }),
  terminalWrite: (id: number, data: string) => invoke<void>('terminal_write', { id, data }),
  terminalResize: (id: number, cols: number, rows: number) => invoke<void>('terminal_resize', { id, cols, rows }),
  terminalKill: (id: number) => invoke<void>('terminal_kill', { id }),
  lspStart: (plugin: string, server: string) =>
    invoke<{ key: string; alreadyRunning?: boolean; command?: string; initializationOptions?: unknown }>('lsp_start', {
      plugin,
      server,
    }),
  lspSend: (key: string, msg: unknown) => invoke<void>('lsp_send', { key, msg }),
  lspStop: (key: string) => invoke<void>('lsp_stop', { key }),
  onFsChanged: (cb: (paths: string[]) => void) =>
    listen<{ paths: string[] }>('fs://changed', (e) => cb(e.payload.paths)),
  onWorkspaceChanged: (cb: (w: WorkspaceInfo) => void) =>
    listen<WorkspaceInfo>('workspace://changed', (e) => cb(e.payload)),
  onSearchResult: (cb: (id: number, file: SearchFile) => void) =>
    listen<{ id: number; file: SearchFile }>('search://result', (e) => cb(e.payload.id, e.payload.file)),
  onSearchDone: (cb: (id: number, summary?: SearchSummary, error?: string) => void) =>
    listen<{ id: number; summary?: SearchSummary; error?: string }>('search://done', (e) =>
      cb(e.payload.id, e.payload.summary, e.payload.error),
    ),
  onTerminalData: (cb: (id: number, data: string) => void) =>
    listen<{ id: number; data: string }>('terminal://data', (e) => cb(e.payload.id, e.payload.data)),
  onTerminalExit: (cb: (id: number, code: number | null) => void) =>
    listen<{ id: number; code: number | null }>('terminal://exit', (e) => cb(e.payload.id, e.payload.code)),
  onLspMessage: (cb: (key: string, msg: unknown) => void) =>
    listen<{ key: string; msg: unknown }>('lsp://message', (e) => cb(e.payload.key, e.payload.msg)),
  onLspStderr: (cb: (key: string, line: string) => void) =>
    listen<{ key: string; line: string }>('lsp://stderr', (e) => cb(e.payload.key, e.payload.line)),
  onLspExit: (cb: (key: string, code: number | null) => void) =>
    listen<{ key: string; code: number | null }>('lsp://exit', (e) => cb(e.payload.key, e.payload.code)),

  bootstrap: () => invoke<Bootstrap>('bootstrap'),
  webviewReset: () => invoke<void>('webview_reset'),
  commandsList: () => invoke<CommandInfo[]>('commands_list'),
  commandsRegister: (commands: Omit<CommandInfo, 'argsSchema'>[]) => invoke<void>('commands_register', { commands }),
  commandsUnregister: (ids: string[]) => invoke<void>('commands_unregister', { ids }),
  commandsExecute: <T = unknown>(id: string, args?: unknown) =>
    invoke<T>('commands_execute', { id, args: args === undefined ? null : args }),
  commandResolve: (callId: number, ok: boolean, value?: unknown, error?: string) =>
    invoke<void>('command_resolve', { callId, ok, value: value ?? null, error: error ?? null }),
  settingsSet: (key: string, value: unknown) =>
    invoke<unknown>('settings_set', { key, value: value === undefined ? null : value }),
  pluginsRescan: () =>
    invoke<{ plugins: PluginsPayload; settings: SettingsPayload; commands: CommandInfo[] }>('plugins_rescan'),
  windowSetThemeKind: (kind: string) => invoke<void>('window_set_theme_kind', { kind }),
  appReady: () => invoke<void>('app_ready'),

  pluginsGrants: () => invoke<Record<string, Grant>>('plugins_grants'),
  pluginsGrant: (id: string, version: string, permissions: string[]) =>
    invoke<void>('plugins_grant', { id, version, permissions }),
  pluginsRevoke: (id: string) => invoke<void>('plugins_revoke', { id }),
  pluginStorageGet: (plugin: string) => invoke<Record<string, unknown>>('plugin_storage_get', { plugin }),
  pluginStorageSet: (plugin: string, key: string, value: unknown) =>
    invoke<void>('plugin_storage_set', { plugin, key, value: value === undefined ? null : value }),
  pluginProcessRun: (args: { program: string; args?: string[]; cwd?: string; timeoutMs?: number }) =>
    invoke<{ code: number | null; stdout: string; stderr: string; durationMs: number }>('plugin_process_run', {
      args,
    }),
  pluginFetch: (args: { url: string; method?: string; headers?: Record<string, string>; body?: string }) =>
    invoke<{ status: number; body: string }>('plugin_fetch', { args }),
  pluginsInstall: (args: { path?: string; url?: string; git?: string; allowUnsigned?: boolean }) =>
    invoke<InstallResult>('plugins_install', { args }),
  pluginsUninstall: (id: string) => invoke<void>('plugins_uninstall', { id }),
  pluginsPack: (id: string, out: string) => invoke<{ out: string; signed: boolean }>('plugins_pack', { id, out }),
  pluginDevScaffold: (args: { name: string; description?: string; request?: string; kinds?: string[] }) =>
    invoke<{ id: string; dir: string }>('plugin_dev_scaffold', { args }),
  pluginDevValidate: (id: string) =>
    invoke<{ ok: boolean; errors: string[]; warnings: string[] }>('plugin_dev_validate', { id }),
  pluginDevFiles: (id: string) =>
    invoke<{ dir: string; files: { path: string; text: string; original: string | null }[] }>('plugin_dev_files', {
      id,
    }),
  pluginDevKeep: (id: string) => invoke<{ dir: string }>('plugin_dev_keep', { id }),
  pluginDevDiscard: (id: string) => invoke<void>('plugin_dev_discard', { id }),

  onCommandInvoke: (cb: (e: CommandInvokeEvent) => void): Promise<UnlistenFn> =>
    listen<CommandInvokeEvent>('command://invoke', (e) => cb(e.payload)),
  onSettingsChanged: (cb: (changes: Record<string, unknown>) => void): Promise<UnlistenFn> =>
    listen<{ changes: Record<string, unknown> }>('settings://changed', (e) => cb(e.payload.changes)),
  onPluginsChanged: (
    cb: (p: { plugins: PluginsPayload; settings: SettingsPayload; commands: CommandInfo[] }) => void,
  ): Promise<UnlistenFn> => listen('plugins://changed', (e) => cb(e.payload as never)),
};

/** Base URL of a plugin's files (custom `opcode-plugin` scheme; ADR-003). */
export function pluginUrl(pluginId: string, path: string): string {
  const clean = path
    .replace(/^\.?\//, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `http://opcode-plugin.localhost/${encodeURIComponent(pluginId)}/${clean}`;
}
