/**
 * Messages between the PluginHost (UI thread) and a plugin worker.
 * Internal to Opcode; plugins only see the `OpcodeApi` built on top of it.
 */
import type {
  ActiveDocument,
  BuildInfo,
  BuildResult,
  CommandInfo,
  CompletionItem,
  CursorEvent,
  DebugState,
  Diagnostic,
  HoverResult,
  Notification,
  PeInfo,
  Permission,
  Position,
  ProcessResult,
  QuickPickItem,
  StatusBarItemOptions,
  TaskOptions,
  TestResult,
  ThemeInfo,
  ToolchainInfo,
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
  'ui.postMessage': { params: { panelId: string; message: unknown }; result: null };
  'ui.quickPick': { params: { items: (string | QuickPickItem)[]; placeholder?: string }; result: string | null };
  'ui.inputBox': { params: { prompt: string; value?: string }; result: string | null };
  'ui.statusItem': { params: StatusBarItemOptions & { remove?: boolean }; result: null };
  'languages.setDiagnostics': { params: { path: string; diagnostics: Diagnostic[] }; result: null };
  'languages.clearDiagnostics': { params: Record<string, never>; result: null };
  'workspace.root': { params: Record<string, never>; result: string | null };
  'workspace.read': { params: { path: string }; result: string };
  'workspace.write': { params: { path: string; text: string }; result: null };
  'workspace.list': { params: { glob?: string; max?: number }; result: string[] };
  'workspace.open': { params: { path: string; line?: number }; result: null };
  'build.info': { params: Record<string, never>; result: BuildInfo };
  'build.run': { params: { action: string }; result: BuildResult };
  'build.peInfo': { params: { file: string }; result: PeInfo };
  'debug.state': { params: Record<string, never>; result: DebugState };
  'tasks.run': { params: TaskOptions; result: ProcessResult };
  'tasks.progress': { params: { id: number; title?: string; message?: string; done?: boolean }; result: null };
  'network.fetch': {
    params: { url: string; method?: string; headers?: Record<string, string>; body?: string };
    result: { status: number; body: string };
  };
  'storage.get': { params: { key: string }; result: unknown };
  'storage.set': { params: { key: string; value: unknown }; result: null };
  'toolchains.active': { params: Record<string, never>; result: ToolchainInfo };
  'themes.active': { params: Record<string, never>; result: ThemeInfo };
  'templates.list': {
    params: Record<string, never>;
    result: { id: string; name: string; category: string; description: string }[];
  };
  'packages.search': {
    params: { query: string };
    result: { source: string; package: string; name: string; version: string; description: string }[];
  };
  'events.subscribe': { params: { event: PluginEvent }; result: null };
}

/** Events a worker can subscribe to (the host only sends subscribed ones). */
export type PluginEvent = 'cursor' | 'fileSaved' | 'buildFinished' | 'debugStopped' | 'themeChanged' | 'webviewMessage';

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
  | { type: 'event'; name: 'fileSaved'; data: { path: string } }
  | { type: 'event'; name: 'buildFinished'; data: BuildResult }
  | { type: 'event'; name: 'debugStopped'; data: DebugState }
  | { type: 'event'; name: 'themeChanged'; data: ThemeInfo }
  | { type: 'event'; name: 'webviewMessage'; data: { panelId: string; message: unknown } }
  | { type: 'runTests'; reqId: number }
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
  | { type: 'log'; level: LogLevel; message: string }
  | { type: 'testResults'; reqId: number; results: TestResult[] }
  /** Time spent in plugin code since the last report (Plugin Manager statistics). */
  | { type: 'stats'; busyMs: number; calls: number };
