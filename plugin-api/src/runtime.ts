/**
 * Worker-side runtime shim. Runs inside each plugin's dedicated Web Worker,
 * builds the `OpcodeApi` object on top of the postMessage protocol, imports
 * the plugin and calls `activate`.
 */
import type {
  CommandHandler,
  CompletionProvider,
  CursorEvent,
  Disposable,
  HoverProvider,
  Notification,
  OpcodeApi,
  PluginContext,
  PluginModule,
  TextDocument,
} from './index.ts';
import { API_VERSION } from './index.ts';
import type { DocRef, HostToWorker, LogLevel, RpcMethod, RpcMethods, WorkerToHost } from './protocol.ts';

export interface WorkerScope {
  postMessage(message: WorkerToHost): void;
  addEventListener(type: 'message', listener: (e: MessageEvent<HostToWorker>) => void): void;
  addEventListener(type: 'unhandledrejection', listener: (e: PromiseRejectionEvent) => void): void;
}

const DEACTIVATE_DEADLINE_MS = 200;

function format(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return a.stack ?? `${a.name}: ${a.message}`;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(' ');
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Documents the host has sent us, so text is transferred once per version. */
class DocCache {
  private docs = new Map<string, { version: number; text: string; lines?: string[] }>();

  resolve(ref: DocRef): TextDocument {
    let entry = this.docs.get(ref.uri);
    if (ref.text !== undefined) {
      entry = { version: ref.version, text: ref.text };
      this.docs.set(ref.uri, entry);
    }
    if (!entry || entry.version !== ref.version) throw new Error(`document ${ref.uri} v${ref.version} not available`);
    const e = entry;
    const lines = () => (e.lines ??= e.text.split(/\r?\n/));
    return Object.freeze({
      uri: ref.uri,
      path: ref.path,
      languageId: ref.languageId,
      version: ref.version,
      getText: () => e.text,
      lineAt: (line: number) => lines()[line - 1] ?? '',
      get lineCount() {
        return lines().length;
      },
    });
  }

  version(uri: string): number | undefined {
    return this.docs.get(uri)?.version;
  }

  drop(uri: string): void {
    this.docs.delete(uri);
  }
}

export function startWorkerRuntime(scope: WorkerScope): void {
  let nextReq = 1;
  let nextProvider = 1;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const handlers = new Map<string, CommandHandler>();
  const providers = new Map<
    number,
    { kind: 'hover'; p: HoverProvider } | { kind: 'completion'; p: CompletionProvider }
  >();
  const settingsListeners = new Set<(keys: string[]) => void>();
  const cursorListeners = new Set<(e: CursorEvent) => void>();
  const docs = new DocCache();
  let cursorSubscribed = false;
  let mod: PluginModule | undefined;
  let context: PluginContext | undefined;

  const post = (m: WorkerToHost) => scope.postMessage(m);
  const log = (level: LogLevel, args: unknown[]) => post({ type: 'log', level, message: format(args) });

  function rpc<M extends RpcMethod>(method: M, params: RpcMethods[M]['params']): Promise<RpcMethods[M]['result']> {
    const reqId = nextReq++;
    return new Promise((resolve, reject) => {
      pending.set(reqId, { resolve: resolve as (v: unknown) => void, reject });
      post({ type: 'rpc', reqId, method, params } as WorkerToHost);
    });
  }

  function registerProvider(
    kind: 'hover' | 'completion',
    languageId: string | string[],
    p: HoverProvider | CompletionProvider,
  ): Disposable {
    const providerId = nextProvider++;
    providers.set(providerId, { kind, p } as never);
    const languageIds = Array.isArray(languageId) ? languageId : [languageId];
    const triggerCharacters = kind === 'completion' ? (p as CompletionProvider).triggerCharacters : undefined;
    const registered = rpc('languages.register', { providerId, kind, languageIds, triggerCharacters });
    registered.catch((e) => log('error', [`register ${kind} provider failed: ${errorMessage(e)}`]));
    return {
      dispose() {
        if (providers.delete(providerId))
          registered.then(() => rpc('languages.unregister', { providerId })).catch(() => {});
      },
    };
  }

  const api: OpcodeApi = Object.freeze({
    version: API_VERSION,
    commands: Object.freeze({
      registerCommand(id: string, handler: CommandHandler): Disposable {
        handlers.set(id, handler);
        const registered = rpc('commands.register', { id });
        registered.catch((e) => log('error', [`registerCommand('${id}') failed: ${errorMessage(e)}`]));
        return {
          dispose() {
            if (handlers.get(id) === handler) {
              handlers.delete(id);
              registered.then(() => rpc('commands.unregister', { id })).catch(() => {});
            }
          },
        };
      },
      executeCommand<T>(id: string, args?: unknown) {
        return rpc('commands.execute', { id, args: args ?? null }) as Promise<T>;
      },
      getCommands() {
        return rpc('commands.list', {});
      },
    }),
    ui: Object.freeze({
      showNotification(n: Notification) {
        rpc('ui.showNotification', n).catch(() => {});
      },
      setPanelContent(panelId: string, markdown: string) {
        rpc('ui.setPanelContent', { panelId, markdown }).catch((e) => log('error', [errorMessage(e)]));
      },
      revealPanel(panelId: string) {
        rpc('ui.revealPanel', { panelId }).catch((e) => log('error', [errorMessage(e)]));
      },
    }),
    settings: Object.freeze({
      get<T>(key: string) {
        return rpc('settings.get', { key }) as Promise<T | undefined>;
      },
      async update(key: string, value: unknown) {
        await rpc('settings.update', { key, value: value === undefined ? null : value });
      },
      onDidChange(listener: (keys: string[]) => void): Disposable {
        settingsListeners.add(listener);
        return { dispose: () => settingsListeners.delete(listener) };
      },
    }),
    log: Object.freeze({
      info: (...a: unknown[]) => log('info', a),
      warn: (...a: unknown[]) => log('warn', a),
      error: (...a: unknown[]) => log('error', a),
    }),
    languages: Object.freeze({
      registerHoverProvider: (languageId: string | string[], p: HoverProvider) =>
        registerProvider('hover', languageId, p),
      registerCompletionProvider: (languageId: string | string[], p: CompletionProvider) =>
        registerProvider('completion', languageId, p),
    }),
    editor: Object.freeze({
      onDidChangeCursor(listener: (e: CursorEvent) => void): Disposable {
        cursorListeners.add(listener);
        if (!cursorSubscribed) {
          cursorSubscribed = true;
          rpc('editor.subscribe', { event: 'cursor' }).catch((e) => log('error', [errorMessage(e)]));
        }
        return { dispose: () => cursorListeners.delete(listener) };
      },
      getActiveDocument: () => rpc('editor.getActive', {}),
      async replaceSelection(text: string) {
        await rpc('editor.replaceSelection', { text });
      },
      async setText(text: string) {
        await rpc('editor.setText', { text });
      },
    }),
  });

  async function activate(msg: Extract<HostToWorker, { type: 'activate' }>) {
    const url = URL.createObjectURL(new Blob([msg.source], { type: 'text/javascript' }));
    try {
      mod = (await import(/* @vite-ignore */ url)) as PluginModule;
      if (typeof mod.activate !== 'function') throw new Error('plugin main does not export activate()');
      context = Object.freeze({
        id: msg.plugin.id,
        version: msg.plugin.version,
        permissions: Object.freeze([...msg.plugin.permissions]),
        baseUrl: msg.plugin.baseUrl,
        subscriptions: [],
      });
      await mod.activate(api, context);
      post({ type: 'activated' });
    } catch (e) {
      post({ type: 'activateFailed', error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function deactivate() {
    const work = (async () => {
      for (const d of context?.subscriptions.splice(0) ?? []) {
        try {
          d.dispose();
        } catch (e) {
          log('warn', ['dispose failed:', e]);
        }
      }
      await mod?.deactivate?.();
    })();
    const deadline = new Promise((r) => setTimeout(r, DEACTIVATE_DEADLINE_MS));
    await Promise.race([work.catch((e) => log('error', ['deactivate failed:', e])), deadline]);
    post({ type: 'deactivated' });
  }

  async function invoke(callId: number, command: string, args: unknown) {
    const handler = handlers.get(command);
    if (!handler) {
      post({ type: 'invokeResult', callId, ok: false, error: `no handler for '${command}' in this plugin` });
      return;
    }
    try {
      const value = await handler(args);
      post({ type: 'invokeResult', callId, ok: true, value: value === undefined ? null : value });
    } catch (e) {
      log('error', [`command '${command}' failed:`, e]);
      post({ type: 'invokeResult', callId, ok: false, error: errorMessage(e) });
    }
  }

  async function provide(msg: Extract<HostToWorker, { type: 'provide' }>) {
    const entry = providers.get(msg.providerId);
    try {
      if (!entry) throw new Error('provider was disposed');
      const doc = docs.resolve(msg.doc);
      const value =
        entry.kind === 'hover'
          ? await entry.p.provideHover(doc, msg.position)
          : await entry.p.provideCompletionItems(doc, msg.position);
      post({ type: 'provideResult', reqId: msg.reqId, ok: true, value: value ?? null });
    } catch (e) {
      post({ type: 'provideResult', reqId: msg.reqId, ok: false, error: errorMessage(e) });
    }
  }

  scope.addEventListener('unhandledrejection', (e) => log('error', ['unhandled rejection:', e.reason]));

  scope.addEventListener('message', (e) => {
    const msg = e.data;
    switch (msg.type) {
      case 'activate':
        void activate(msg);
        break;
      case 'invoke':
        void invoke(msg.callId, msg.command, msg.args);
        break;
      case 'provide':
        void provide(msg);
        break;
      case 'event':
        for (const l of cursorListeners) {
          try {
            l(msg.data);
          } catch (err) {
            log('error', ['cursor listener failed:', err]);
          }
        }
        break;
      case 'docClosed':
        docs.drop(msg.uri);
        break;
      case 'rpcResult': {
        const p = pending.get(msg.reqId);
        if (!p) break;
        pending.delete(msg.reqId);
        if (msg.ok) p.resolve(msg.value);
        else p.reject(new Error(msg.error));
        break;
      }
      case 'settingsChanged':
        for (const l of settingsListeners) {
          try {
            l(msg.keys);
          } catch (err) {
            log('error', ['settings listener failed:', err]);
          }
        }
        break;
      case 'deactivate':
        void deactivate();
        break;
    }
  });
}
