/**
 * Messages between the PluginHost (UI thread) and a plugin worker.
 * Internal to Opcode; plugins only see the `OpcodeApi` built on top of it.
 */
import type {
  ActiveDocument,
  CommandInfo,
  CompletionItem,
  CursorEvent,
  HoverResult,
  Notification,
  Permission,
  Position,
} from './index.ts';

export type ProviderKind = 'hover' | 'completion';

export interface RpcMethods {
  'commands.register': { params: { id: string }; result: null };
  'commands.unregister': { params: { id: string }; result: null };
  'commands.execute': { params: { id: string; args: unknown }; result: unknown };
  'commands.list': { params: Record<string, never>; result: CommandInfo[] };
  'ui.showNotification': { params: Notification; result: null };
  'ui.setPanelContent': { params: { panelId: string; markdown: string }; result: null };
  'ui.revealPanel': { params: { panelId: string }; result: null };
  'settings.get': { params: { key: string }; result: unknown };
  'settings.update': { params: { key: string; value: unknown }; result: null };
  'languages.register': {
    params: { providerId: number; kind: ProviderKind; languageIds: string[]; triggerCharacters?: string[] };
    result: null;
  };
  'languages.unregister': { params: { providerId: number }; result: null };
  'editor.subscribe': { params: { event: 'cursor' }; result: null };
  'editor.getActive': { params: Record<string, never>; result: ActiveDocument | null };
  'editor.replaceSelection': { params: { text: string }; result: null };
  'editor.setText': { params: { text: string }; result: null };
}

export type RpcMethod = keyof RpcMethods;

export type LogLevel = 'info' | 'warn' | 'error';

/** Document snapshot sent with provider calls; `text` only when the worker lacks this version. */
export interface DocRef {
  uri: string;
  path: string;
  languageId: string;
  version: number;
  text?: string;
}

export type ProviderResult = HoverResult | CompletionItem[] | null;

export type HostToWorker =
  | {
      type: 'activate';
      plugin: { id: string; version: string; permissions: Permission[]; baseUrl: string };
      source: string;
    }
  | { type: 'invoke'; callId: number; command: string; args: unknown }
  | { type: 'rpcResult'; reqId: number; ok: true; value: unknown }
  | { type: 'rpcResult'; reqId: number; ok: false; error: string }
  | { type: 'provide'; reqId: number; providerId: number; doc: DocRef; position: Position }
  | { type: 'event'; name: 'cursor'; data: CursorEvent }
  | { type: 'docClosed'; uri: string }
  | { type: 'settingsChanged'; keys: string[] }
  | { type: 'deactivate' };

export type WorkerToHost =
  | { [M in RpcMethod]: { type: 'rpc'; reqId: number; method: M; params: RpcMethods[M]['params'] } }[RpcMethod]
  | { type: 'activated' }
  | { type: 'activateFailed'; error: string }
  | { type: 'invokeResult'; callId: number; ok: true; value: unknown }
  | { type: 'invokeResult'; callId: number; ok: false; error: string }
  | { type: 'provideResult'; reqId: number; ok: true; value: ProviderResult }
  | { type: 'provideResult'; reqId: number; ok: false; error: string }
  | { type: 'deactivated' }
  | { type: 'log'; level: LogLevel; message: string };
