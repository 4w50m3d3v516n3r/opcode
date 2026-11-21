/**
 * PluginHost: one dedicated Web Worker per activated plugin (ADR-003).
 * Lazy activation, permission checks on every RPC, crash isolation with
 * backoff restart, and hot reload without reloading the UI.
 */
import type { CursorEvent, Permission } from '@opcode/api';
import type { DocRef, HostToWorker, ProviderResult, RpcMethod, WorkerToHost } from '@opcode/api/protocol';
import { createStore } from 'solid-js/store';
import { setPluginDispatch } from '../core/commands.ts';
import { type DiscoveredPlugin, ipc, pluginUrl } from '../core/ipc.ts';
import { append, log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { onDocClosed, onDocOpened } from '../editor/documents.ts';
import { onCursor } from '../editor/editorHost.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import {
  activeDocument,
  DocSync,
  panelId,
  registerPluginProvider,
  replaceSelection,
  setActiveText,
  setPluginPanelContent,
} from './bridge.ts';

export type PluginStatus = 'static' | 'inactive' | 'activating' | 'active' | 'failed' | 'crashed' | 'blocked';

export interface PluginView {
  status: PluginStatus;
  error?: string;
  activationMs?: number;
  commands: string[];
}

const ACTIVATION_TIMEOUT_MS = 10_000;
const INVOKE_TIMEOUT_MS = 30_000;
/** Providers answer on the typing path; a slow plugin must not block the editor. */
const PROVIDE_TIMEOUT_MS = 3_000;
const RESTART_BACKOFF_MS = [1000, 2000, 4000];
const CRASH_WINDOW_MS = 60_000;

/** Permission needed per RPC method; `null` = always allowed. */
const RPC_PERMISSIONS: Record<RpcMethod, Permission | null> = {
  'commands.register': null,
  'commands.unregister': null,
  'commands.execute': null,
  'commands.list': null,
  'ui.showNotification': null,
  'ui.setPanelContent': null,
  'ui.revealPanel': null,
  'settings.get': null,
  'settings.update': null,
  'languages.register': null,
  'languages.unregister': null,
  'editor.subscribe': null,
  'editor.getActive': null,
  'editor.replaceSelection': 'editor',
  'editor.setText': 'editor',
};

interface Record_ {
  providers: Map<number, { dispose(): void }>;
  provides: Map<number, { resolve(v: ProviderResult): void; reject(e: Error): void }>;
  nextProvide: number;
  docSync: DocSync;
  cursorSubscribed: boolean;
  plugin: DiscoveredPlugin;
  worker?: Worker;
  activating?: Promise<void>;
  activated?: { resolve(): void; reject(e: Error): void };
  deactivated?: () => void;
  commands: Set<string>;
  invokes: Map<number, { resolve(v: unknown): void; reject(e: Error): void }>;
  nextCall: number;
  crashes: number[];
  restartTimer?: ReturnType<typeof setTimeout>;
}

const [views, setViews] = createStore<Record<string, PluginView>>({});

export { views as pluginViews };

const records = new Map<string, Record_>();

function channel(id: string): string {
  return `Plugin: ${id}`;
}

function setView(id: string, patch: Partial<PluginView>): void {
  setViews(id, (v) => ({ ...(v ?? { status: 'inactive', commands: [] }), ...patch }));
}

function post(rec: Record_, msg: HostToWorker): void {
  rec.worker?.postMessage(msg);
}

function initialStatus(p: DiscoveredPlugin): Pick<PluginView, 'status' | 'error'> {
  if (!p.manifest.main) return { status: 'static' };
  if (!p.bundled && p.manifest.permissions.length > 0)
    return {
      status: 'blocked',
      error: `Requests permissions (${p.manifest.permissions.join(', ')}). Permission approval for third-party plugins arrives in M6; until then such plugins stay disabled.`,
    };
  return { status: 'inactive' };
}

export const pluginHost = {
  /** Replace the plugin set (startup or rescan). Running workers are stopped. */
  async setPlugins(list: DiscoveredPlugin[]): Promise<void> {
    await Promise.all([...records.keys()].map((id) => this.deactivate(id)));
    records.clear();
    setViews(() => ({}));
    for (const p of list) {
      records.set(p.manifest.id, {
        plugin: p,
        commands: new Set(),
        invokes: new Map(),
        nextCall: 1,
        crashes: [],
        providers: new Map(),
        provides: new Map(),
        nextProvide: 1,
        docSync: new DocSync(),
        cursorSubscribed: false,
      });
      setViews(p.manifest.id, { ...initialStatus(p), commands: [] });
    }
  },

  /** Fire `*` and `onStartupFinished` activations. */
  activateStartupPlugins(): void {
    for (const rec of records.values()) {
      const ev = rec.plugin.manifest.activationEvents;
      if (ev.includes('*') || ev.includes('onStartupFinished'))
        void this.activate(rec.plugin.manifest.id).catch(() => {});
    }
  },

  /** Activate every plugin listening for `event` (e.g. `onLanguage:nasm`). */
  activateByEvent(event: string): void {
    for (const rec of records.values()) {
      if (rec.plugin.manifest.activationEvents.includes(event) && views[rec.plugin.manifest.id]?.status === 'inactive')
        void this.activate(rec.plugin.manifest.id).catch(() => {});
    }
  },

  activate(id: string): Promise<void> {
    const rec = records.get(id);
    if (!rec) return Promise.reject(new Error(`unknown plugin '${id}'`));
    const status = views[id]?.status;
    if (status === 'active') return Promise.resolve();
    if (status === 'static') return Promise.resolve();
    if (status === 'blocked') return Promise.reject(new Error(views[id]?.error ?? 'plugin is blocked'));
    rec.activating ??= startWorker(rec).finally(() => {
      rec.activating = undefined;
    });
    return rec.activating;
  },

  async deactivate(id: string): Promise<void> {
    const rec = records.get(id);
    if (!rec?.worker) return;
    clearTimeout(rec.restartTimer);
    const done = new Promise<void>((resolve) => {
      rec.deactivated = resolve;
      setTimeout(resolve, 300);
    });
    post(rec, { type: 'deactivate' });
    await done;
    stopWorker(rec, 'deactivated');
    const initial = initialStatus(rec.plugin);
    setView(id, { status: initial.status, error: initial.error, commands: [] });
  },

  /** Hot reload: stop, then start a fresh worker. */
  async reload(id: string): Promise<number> {
    const t0 = performance.now();
    await this.deactivate(id);
    const rec = records.get(id);
    if (rec) rec.crashes = [];
    await this.activate(id);
    const ms = performance.now() - t0;
    append(channel(id), 'info', `reloaded in ${ms.toFixed(0)} ms`);
    return ms;
  },

  async invoke(pluginId: string, command: string, args: unknown): Promise<unknown> {
    await this.activate(pluginId);
    const rec = records.get(pluginId);
    if (!rec?.worker) throw new Error(`plugin '${pluginId}' is not running`);
    if (!rec.commands.has(command)) throw new Error(`plugin '${pluginId}' did not register a handler for '${command}'`);
    const callId = rec.nextCall++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        rec.invokes.delete(callId);
        reject(new Error(`'${command}' timed out`));
      }, INVOKE_TIMEOUT_MS);
      rec.invokes.set(callId, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      post(rec, { type: 'invoke', callId, command, args });
    });
  },

  broadcastSettingsChanged(keys: string[]): void {
    for (const rec of records.values()) post(rec, { type: 'settingsChanged', keys });
  },

  list(): DiscoveredPlugin[] {
    return [...records.values()].map((r) => r.plugin);
  },
};

setPluginDispatch((plugin, id, args) => pluginHost.invoke(plugin, id, args));

// Editor events → workers.
onDocOpened((doc) => pluginHost.activateByEvent(`onLanguage:${doc.model.getLanguageId()}`));
onDocClosed((doc) => {
  for (const rec of records.values()) {
    rec.docSync.forget(doc.model.uri.toString());
    post(rec, { type: 'docClosed', uri: doc.model.uri.toString() });
  }
});
onCursor((c) => {
  const data: CursorEvent = {
    uri: c.doc.model.uri.toString(),
    path: c.doc.path,
    languageId: c.doc.model.getLanguageId(),
    position: { line: c.line, column: c.column },
    lineText: c.lineText,
    word: c.word,
  };
  for (const rec of records.values()) if (rec.cursorSubscribed) post(rec, { type: 'event', name: 'cursor', data });
});

function provideFrom(rec: Record_) {
  return (providerId: number, doc: DocRef, position: { line: number; column: number }): Promise<ProviderResult> => {
    if (!rec.worker) return Promise.resolve(null);
    const reqId = rec.nextProvide++;
    return new Promise<ProviderResult>((resolve) => {
      const timer = setTimeout(() => {
        rec.provides.delete(reqId);
        append(channel(rec.plugin.manifest.id), 'warn', `provider ${providerId} timed out`);
        resolve(null);
      }, PROVIDE_TIMEOUT_MS);
      rec.provides.set(reqId, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          append(channel(rec.plugin.manifest.id), 'error', `provider failed: ${e.message}`);
          resolve(null);
        },
      });
      post(rec, { type: 'provide', reqId, providerId, doc, position });
    });
  };
}

async function startWorker(rec: Record_): Promise<void> {
  const { manifest } = rec.plugin;
  const id = manifest.id;
  const t0 = performance.now();
  setView(id, { status: 'activating', error: undefined });
  try {
    const res = await fetch(pluginUrl(id, manifest.main as string));
    if (!res.ok) throw new Error(`could not load ${manifest.main}: HTTP ${res.status}`);
    const source = await res.text();

    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: `plugin:${id}` });
    rec.worker = worker;
    worker.onmessage = (e: MessageEvent<WorkerToHost>) => void onMessage(rec, e.data);
    worker.onerror = (e) => {
      e.preventDefault();
      onCrash(rec, e.message || 'worker error');
    };

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('activation timed out')), ACTIVATION_TIMEOUT_MS);
      rec.activated = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      post(rec, {
        type: 'activate',
        plugin: { id, version: manifest.version, permissions: manifest.permissions, baseUrl: pluginUrl(id, '') },
        source,
      });
    });
    const ms = performance.now() - t0;
    setView(id, { status: 'active', activationMs: ms, commands: [...rec.commands] });
    append(channel(id), 'info', `activated in ${ms.toFixed(1)} ms`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    stopWorker(rec, 'activation failed');
    setView(id, { status: 'failed', error: msg });
    append(channel(id), 'error', `activation failed: ${msg}`);
    notify({ message: `Plugin '${manifest.name}' failed to activate`, detail: msg, severity: 'error' });
    throw e;
  }
}

function stopWorker(rec: Record_, reason: string): void {
  rec.worker?.terminate();
  rec.worker = undefined;
  for (const p of rec.invokes.values()) p.reject(new Error(`plugin ${reason}`));
  rec.invokes.clear();
  rec.activated?.reject(new Error(`plugin ${reason}`));
  rec.activated = undefined;
  if (rec.commands.size) void ipc.commandsUnregister([...rec.commands]).catch(() => {});
  rec.commands.clear();
  for (const p of rec.providers.values()) p.dispose();
  rec.providers.clear();
  for (const p of rec.provides.values()) p.resolve(null);
  rec.provides.clear();
  rec.docSync.reset();
  rec.cursorSubscribed = false;
}

function onCrash(rec: Record_, error: string): void {
  const id = rec.plugin.manifest.id;
  const wasActive = views[id]?.status === 'active';
  stopWorker(rec, 'crashed');
  const now = Date.now();
  rec.crashes = [...rec.crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
  setView(id, { status: 'crashed', error, commands: [] });
  append(channel(id), 'error', `crashed: ${error}`);
  const attempt = rec.crashes.length - 1;
  const delay = RESTART_BACKOFF_MS[attempt];
  if (wasActive && delay !== undefined) {
    notify({
      message: `Plugin '${rec.plugin.manifest.name}' crashed. Restarting…`,
      detail: error,
      severity: 'warning',
    });
    rec.restartTimer = setTimeout(() => void pluginHost.activate(id).catch(() => {}), delay);
  } else {
    notify({
      message: `Plugin '${rec.plugin.manifest.name}' crashed and was stopped`,
      detail: `${error}\nUse "Plugins: Reload Plugin" to try again.`,
      severity: 'error',
    });
  }
}

async function onMessage(rec: Record_, msg: WorkerToHost): Promise<void> {
  const id = rec.plugin.manifest.id;
  switch (msg.type) {
    case 'activated':
      rec.activated?.resolve();
      rec.activated = undefined;
      return;
    case 'activateFailed':
      rec.activated?.reject(new Error(msg.error));
      rec.activated = undefined;
      return;
    case 'deactivated':
      rec.deactivated?.();
      return;
    case 'log':
      append(channel(id), msg.level, msg.message);
      return;
    case 'invokeResult': {
      const p = rec.invokes.get(msg.callId);
      if (!p) return;
      rec.invokes.delete(msg.callId);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(new Error(msg.error));
      return;
    }
    case 'provideResult': {
      const p = rec.provides.get(msg.reqId);
      if (!p) return;
      rec.provides.delete(msg.reqId);
      if (msg.ok) p.resolve(msg.value);
      else p.reject(new Error(msg.error));
      return;
    }
    case 'rpc': {
      const reply = (r: { ok: true; value: unknown } | { ok: false; error: string }) =>
        post(rec, { type: 'rpcResult', reqId: msg.reqId, ...r });
      const needed = RPC_PERMISSIONS[msg.method];
      if (needed && !rec.plugin.manifest.permissions.includes(needed)) {
        reply({ ok: false, error: `permission '${needed}' is required for ${msg.method}` });
        return;
      }
      try {
        reply({ ok: true, value: (await handleRpc(rec, msg)) ?? null });
      } catch (e) {
        reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
  }
}

async function handleRpc(rec: Record_, msg: Extract<WorkerToHost, { type: 'rpc' }>): Promise<unknown> {
  const { manifest } = rec.plugin;
  switch (msg.method) {
    case 'commands.register': {
      const declared = manifest.contributes.commands.find((c) => c.id === msg.params.id);
      rec.commands.add(msg.params.id);
      setView(manifest.id, { commands: [...rec.commands] });
      try {
        await ipc.commandsRegister([
          {
            id: msg.params.id,
            title: declared?.title ?? msg.params.id,
            category: declared?.category ?? manifest.name,
            description: declared?.description,
            owner: { kind: 'plugin', plugin: manifest.id },
          },
        ]);
      } catch (e) {
        rec.commands.delete(msg.params.id);
        throw e;
      }
      return;
    }
    case 'commands.unregister':
      rec.commands.delete(msg.params.id);
      await ipc.commandsUnregister([msg.params.id]);
      return;
    case 'commands.execute':
      return ipc.commandsExecute(msg.params.id, msg.params.args);
    case 'commands.list':
      return ipc.commandsList();
    case 'ui.showNotification':
      notify({ ...msg.params, source: manifest.name });
      return;
    case 'settings.get':
      return settings.get(msg.params.key);
    case 'settings.update':
      await settings.set(msg.params.key, msg.params.value);
      return;
    case 'ui.setPanelContent':
      setPluginPanelContent(manifest.id, manifest.contributes.panels, msg.params.panelId, msg.params.markdown);
      return;
    case 'ui.revealPanel':
      if (!manifest.contributes.panels?.some((p) => p.id === msg.params.panelId))
        throw new Error(`panel '${msg.params.panelId}' is not declared in contributes.panels`);
      layoutActions.reveal(panelId(manifest.id, msg.params.panelId));
      return;
    case 'languages.register': {
      const { providerId, kind, languageIds, triggerCharacters } = msg.params;
      const d = await registerPluginProvider(
        kind,
        providerId,
        languageIds,
        triggerCharacters,
        rec.docSync,
        provideFrom(rec),
      );
      if (!rec.worker)
        d.dispose(); // stopped while registering
      else rec.providers.set(providerId, d);
      return;
    }
    case 'languages.unregister':
      rec.providers.get(msg.params.providerId)?.dispose();
      rec.providers.delete(msg.params.providerId);
      return;
    case 'editor.subscribe':
      rec.cursorSubscribed = true;
      return;
    case 'editor.getActive':
      return activeDocument();
    case 'editor.replaceSelection':
      replaceSelection(msg.params.text);
      return;
    case 'editor.setText':
      setActiveText(msg.params.text);
      return;
  }
}

log.info('plugin host ready');
