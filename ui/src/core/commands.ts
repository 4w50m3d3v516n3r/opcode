/**
 * UI side of the Command Bus. The registry lives in the Rust core; this module
 * registers UI handlers there, answers `command://invoke` for UI- and
 * plugin-owned commands, and executes everything through the core so every
 * caller (keyboard, palette, plugins, later MCP) takes the same path.
 */

import type { CommandInfo } from '@opcode/api';
import { createSignal } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { ipc } from './ipc.ts';
import { log } from './log.ts';
import { notify } from './notifications.ts';

export type Handler = (args: unknown) => unknown | Promise<unknown>;

export interface UiCommand {
  id: string;
  title: string;
  category?: string;
  description?: string;
  handler: Handler;
}

type PluginDispatch = (plugin: string, id: string, args: unknown) => Promise<unknown>;

const handlers = new Map<string, Handler>();
let pluginDispatch: PluginDispatch | null = null;
const [commandList, setCommandList] = createSignal<CommandInfo[]>([]);

export { commandList };

export function setPluginDispatch(fn: PluginDispatch): void {
  pluginDispatch = fn;
}

export function setCommands(list: CommandInfo[]): void {
  setCommandList(list);
}

export async function refreshCommands(): Promise<void> {
  setCommandList(await ipc.commandsList());
}

export async function registerUiCommands(cmds: UiCommand[]): Promise<void> {
  for (const c of cmds) handlers.set(c.id, c.handler);
  await ipc.commandsRegister(
    cmds.map(({ id, title, category, description }) => ({
      id,
      title,
      category,
      description,
      owner: { kind: 'webview' },
    })),
  );
}

export function execute<T = unknown>(id: string, args?: unknown): Promise<T> {
  return ipc.commandsExecute<T>(id, args);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Execute on behalf of the user: failures become a notification, not an exception. */
export async function run(id: string, args?: unknown): Promise<unknown> {
  try {
    return await execute(id, args);
  } catch (e) {
    const msg = message(e);
    log.error(`command '${id}' failed: ${msg}`);
    notify({ message: tr('Command failed: {0}', id), detail: msg, severity: 'error' });
    return undefined;
  }
}

export async function startCommandListener(): Promise<void> {
  await ipc.onCommandInvoke(async ({ callId, id, args, owner }) => {
    try {
      let value: unknown;
      if (owner.kind === 'plugin') {
        if (!pluginDispatch) throw new Error('plugin host is not running');
        value = await pluginDispatch(owner.plugin, id, args);
      } else {
        const h = handlers.get(id);
        if (!h) throw new Error(`no UI handler for '${id}'`);
        value = await h(args);
      }
      await ipc.commandResolve(callId, true, value === undefined ? null : value);
    } catch (e) {
      await ipc.commandResolve(callId, false, undefined, message(e));
    }
  });
}
