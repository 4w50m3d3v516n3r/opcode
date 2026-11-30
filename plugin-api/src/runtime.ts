/**
 * Worker-side runtime shim. Runs inside each plugin's dedicated Web Worker,
 * builds the `OpcodeApi` object on top of the postMessage protocol, imports
 * the plugin and calls `activate`.
 */
import type {
  BuildResult,
  CommandHandler,
  CompletionProvider,
  CursorEvent,
  DebugState,
  Diagnostic,
  Disposable,
  HoverProvider,
  Notification,
  OpcodeApi,
  PluginContext,
  PluginModule,
  QuickPickItem,
  StatusBarItem,
  StatusBarItemOptions,
  TaskOptions,
  TestResult,
  TextDocument,
  ThemeInfo,
} from './index.ts';
import { API_VERSION } from './index.ts';
import type { DocRef, HostToWorker, LogLevel, PluginEvent, RpcMethod, RpcMethods, WorkerToHost } from './protocol.ts';

export interface WorkerScope {
  postMessage(message: WorkerToHost): void;
  addEventListener(type: 'message', listener: (e: MessageEvent<HostToWorker>) => void): void;
  addEventListener(type: 'unhandledrejection', listener: (e: PromiseRejectionEvent) => void): void;
}

const DEACTIVATE_DEADLINE_MS = 200;
const STATS_INTERVAL_MS = 2000;
const TEST_TIMEOUT_MS = 30_000;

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

  drop(uri: string): void {
    this.docs.delete(uri);
  }
}

export function startWorkerRuntime(scope: WorkerScope): void {
  let nextReq = 1;
  let nextProvider = 1;
  let nextProgress = 1;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  const handlers = new Map<string, CommandHandler>();
  const providers = new Map<
    number,
    { kind: 'hover'; p: HoverProvider } | { kind: 'completion'; p: CompletionProvider }
  >();
  const settingsListeners = new Set<(keys: string[]) => void>();
  const listeners: { [E in PluginEvent]: Set<(data: never) => void> } = {
    cursor: new Set(),
    fileSaved: new Set(),
    buildFinished: new Set(),
    debugStopped: new Set(),
    themeChanged: new Set(),
    webviewMessage: new Set(),
  };
  const subscribed = new Set<PluginEvent>();
  const docs = new DocCache();
  let mod: PluginModule | undefined;
  let context: PluginContext | undefined;

  // Busy time in plugin code, reported to the Plugin Manager.
  let busyMs = 0;
  let calls = 0;
  async function timed<T>(work: () => T | Promise<T>): Promise<T> {
    const t0 = performance.now();
    calls++;
    try {
      return await work();
    } finally {
      busyMs += performance.now() - t0;
    }
  }
  setInterval(() => {
    if (calls === 0) return;
    post({ type: 'stats', busyMs, calls });
    busyMs = 0;
    calls = 0;
  }, STATS_INTERVAL_MS);

  const post = (m: WorkerToHost) => scope.postMessage(m);
  const log = (level: LogLevel, args: unknown[]) => post({ type: 'log', level, message: format(args) });

  function rpc<M extends RpcMethod>(method: M, params: RpcMethods[M]['params']): Promise<RpcMethods[M]['result']> {
    const reqId = nextReq++;
    return new Promise((resolve, reject) => {
      pending.set(reqId, { resolve: resolve as (v: unknown) => void, reject });
      post({ type: 'rpc', reqId, method, params } as WorkerToHost);
    });
  }

  function on<E extends PluginEvent>(event: E, listener: (data: never) => void): Disposable {
    listeners[event].add(listener);
    if (!subscribed.has(event)) {
      subscribed.add(event);
      const call =
        event === 'cursor' ? rpc('editor.subscribe', { event: 'cursor' }) : rpc('events.subscribe', { event });
      call.catch((e) => log('error', [`subscribing to ${event} failed: ${errorMessage(e)}`]));
    }
    return { dispose: () => listeners[event].delete(listener) };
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
      postMessage(panelId: string, message: unknown) {
        rpc('ui.postMessage', { panelId, message }).catch((e) => log('error', [errorMessage(e)]));
      },
      onDidReceiveMessage(panelId: string, listener: (message: unknown) => void): Disposable {
        return on('webviewMessage', ((d: { panelId: string; message: unknown }) => {
          if (d.panelId === panelId) listener(d.message);
        }) as never);
      },
      async showQuickPick(items: (string | QuickPickItem)[], options?: { placeholder?: string }) {
        return (await rpc('ui.quickPick', { items, placeholder: options?.placeholder })) ?? undefined;
      },
      async showInputBox(options: { prompt: string; value?: string }) {
        return (await rpc('ui.inputBox', options)) ?? undefined;
      },
      createStatusBarItem(options: StatusBarItemOptions): StatusBarItem {
        let current = { ...options };
        const send = () =>
          rpc('ui.statusItem', current).catch((e) => log('error', [`status bar item: ${errorMessage(e)}`]));
        void send();
        return {
          update(patch) {
            current = { ...current, ...patch };
            void send();
          },
          dispose() {
            rpc('ui.statusItem', { ...current, remove: true }).catch(() => {});
          },
        };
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
      setDiagnostics(path: string, diagnostics: Diagnostic[]) {
        rpc('languages.setDiagnostics', { path, diagnostics }).catch((e) => log('error', [errorMessage(e)]));
      },
      clearDiagnostics() {
        rpc('languages.clearDiagnostics', {}).catch(() => {});
      },
    }),
    editor: Object.freeze({
      onDidChangeCursor: (listener: (e: CursorEvent) => void): Disposable => on('cursor', listener as never),
      getActiveDocument: () => rpc('editor.getActive', {}),
      async replaceSelection(text: string) {
        await rpc('editor.replaceSelection', { text });
      },
      async setText(text: string) {
        await rpc('editor.setText', { text });
      },
    }),
    workspace: Object.freeze({
      getRootPath: () => rpc('workspace.root', {}),
      readFile: (path: string) => rpc('workspace.read', { path }),
      async writeFile(path: string, text: string) {
        await rpc('workspace.write', { path, text });
      },
      listFiles: (options?: { glob?: string; max?: number }) => rpc('workspace.list', options ?? {}),
      async openFile(path: string, line?: number) {
        await rpc('workspace.open', { path, line });
      },
      onDidSaveFile: (listener: (path: string) => void): Disposable =>
        on('fileSaved', ((d: { path: string }) => listener(d.path)) as never),
    }),
    build: Object.freeze({
      getInfo: () => rpc('build.info', {}),
      run: (action: 'build' | 'rebuild' | 'clean' | 'configure' = 'build') => rpc('build.run', { action }),
      onDidFinish: (listener: (r: BuildResult) => void): Disposable => on('buildFinished', listener as never),
      getPeInfo: (file: string) => rpc('build.peInfo', { file }),
    }),
    debug: Object.freeze({
      getState: () => rpc('debug.state', {}),
      onDidStop: (listener: (s: DebugState) => void): Disposable => on('debugStopped', listener as never),
    }),
    tasks: Object.freeze({
      run: (task: TaskOptions) => rpc('tasks.run', task),
      async withProgress<T>(title: string, work: (report: (message: string) => void) => Promise<T>): Promise<T> {
        const id = nextProgress++;
        await rpc('tasks.progress', { id, title });
        try {
          return await work((message) => void rpc('tasks.progress', { id, message }).catch(() => {}));
        } finally {
          rpc('tasks.progress', { id, done: true }).catch(() => {});
        }
      },
    }),
    network: Object.freeze({
      fetch: (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
        rpc('network.fetch', { url, ...init }),
    }),
    storage: Object.freeze({
      async get<T>(key: string) {
        const v = await rpc('storage.get', { key });
        return (v ?? undefined) as T | undefined;
      },
      async set(key: string, value: unknown) {
        await rpc('storage.set', { key, value: value === undefined ? null : value });
      },
      async delete(key: string) {
        await rpc('storage.set', { key, value: null });
      },
    }),
    toolchains: Object.freeze({ getActive: () => rpc('toolchains.active', {}) }),
    themes: Object.freeze({
      getActive: () => rpc('themes.active', {}),
      onDidChange: (listener: (t: ThemeInfo) => void): Disposable => on('themeChanged', listener as never),
    }),
    templates: Object.freeze({ list: () => rpc('templates.list', {}) }),
    packages: Object.freeze({ search: (query: string) => rpc('packages.search', { query }) }),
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
      const m = mod;
      const ctx = context;
      await timed(() => m.activate(api, ctx));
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
      const value = await timed(() => handler(args));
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
      const value = await timed(() =>
        entry.kind === 'hover'
          ? entry.p.provideHover(doc, msg.position)
          : entry.p.provideCompletionItems(doc, msg.position),
      );
      post({ type: 'provideResult', reqId: msg.reqId, ok: true, value: value ?? null });
    } catch (e) {
      post({ type: 'provideResult', reqId: msg.reqId, ok: false, error: errorMessage(e) });
    }
  }

  async function runTests(reqId: number) {
    const results: TestResult[] = [];
    const tests = mod?.tests ?? {};
    for (const [name, test] of Object.entries(tests)) {
      const t0 = performance.now();
      try {
        if (!context) throw new Error('the plugin is not active');
        const ctx = context;
        await Promise.race([
          timed(() => test(api, ctx)),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timed out after 30 s')), TEST_TIMEOUT_MS)),
        ]);
        results.push({ name, ok: true, durationMs: performance.now() - t0 });
      } catch (e) {
        results.push({ name, ok: false, error: errorMessage(e), durationMs: performance.now() - t0 });
      }
    }
    post({ type: 'testResults', reqId, results });
  }

  function emit(name: PluginEvent, data: unknown) {
    for (const l of listeners[name]) {
      void timed(() => (l as (d: unknown) => void)(data)).catch((err) =>
        log('error', [`${name} listener failed:`, err]),
      );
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
        emit(msg.name, msg.data);
        break;
      case 'runTests':
        void runTests(msg.reqId);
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
