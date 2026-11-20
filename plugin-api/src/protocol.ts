/**
 * Messages between the PluginHost (UI thread) and a plugin worker.
 * Internal to Opcode; plugins only see the `OpcodeApi` built on top of it.
 */
import type { CommandInfo, Notification, Permission } from './index.ts';

export interface RpcMethods {
  'commands.register': { params: { id: string }; result: null };
  'commands.unregister': { params: { id: string }; result: null };
  'commands.execute': { params: { id: string; args: unknown }; result: unknown };
  'commands.list': { params: Record<string, never>; result: CommandInfo[] };
  'ui.showNotification': { params: Notification; result: null };
  'settings.get': { params: { key: string }; result: unknown };
  'settings.update': { params: { key: string; value: unknown }; result: null };
}

export type RpcMethod = keyof RpcMethods;

export type LogLevel = 'info' | 'warn' | 'error';

export type HostToWorker =
  | {
      type: 'activate';
      plugin: { id: string; version: string; permissions: Permission[] };
      source: string;
    }
  | { type: 'invoke'; callId: number; command: string; args: unknown }
  | { type: 'rpcResult'; reqId: number; ok: true; value: unknown }
  | { type: 'rpcResult'; reqId: number; ok: false; error: string }
  | { type: 'settingsChanged'; keys: string[] }
  | { type: 'deactivate' };

export type WorkerToHost =
  | { [M in RpcMethod]: { type: 'rpc'; reqId: number; method: M; params: RpcMethods[M]['params'] } }[RpcMethod]
  | { type: 'activated' }
  | { type: 'activateFailed'; error: string }
  | { type: 'invokeResult'; callId: number; ok: true; value: unknown }
  | { type: 'invokeResult'; callId: number; ok: false; error: string }
  | { type: 'deactivated' }
  | { type: 'log'; level: LogLevel; message: string };
