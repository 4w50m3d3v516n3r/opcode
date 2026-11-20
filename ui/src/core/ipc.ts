/** Typed wrappers around the Rust core's IPC surface (core/opcode-app/src/ipc.rs). */
import type { CommandInfo, PluginManifest, SettingSchema } from '@opcode/api';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface DiscoveredPlugin {
  manifest: PluginManifest;
  dir: string;
  bundled: boolean;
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

export const ipc = {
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
