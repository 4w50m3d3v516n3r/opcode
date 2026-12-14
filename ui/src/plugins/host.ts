/**
 * PluginHost: one dedicated Web Worker per activated plugin (ADR-003).
 * Lazy activation, permission checks on every RPC, crash isolation with
 * backoff restart, and hot reload without reloading the UI.
 */

import type { BuildResult, CursorEvent, DebugState, Permission, TestResult } from '@opcode/api';
import type { DocRef, HostToWorker, PluginEvent, ProviderResult, RpcMethod, WorkerToHost } from '@opcode/api/protocol';
import { createEffect, createRoot, on } from 'solid-js';
import { createStore } from 'solid-js/store';
import { setPluginDispatch } from '../core/commands.ts';
import { type DiscoveredPlugin, type Grant, ipc, pluginUrl } from '../core/ipc.ts';
import { append, channels, log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { startTask, type TaskHandle } from '../core/tasks.ts';
import { currentTheme } from '../core/theme.ts';
import { onDocClosed, onDocOpened, onDocSaved } from '../editor/documents.ts';
import { onCursor } from '../editor/editorHost.ts';
import { tr } from '../i18n/i18n.ts';
import { clearOwner, setFileProblems } from '../problems/problems.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { showInputBox, showQuickPick } from '../workbench/palette.ts';
import {
  activeDocument,
  DocSync,
  panelId,
  registerPluginProvider,
  replaceSelection,
  setActiveText,
  setPluginPanelContent,
} from './bridge.ts';
import {
  clearStatusItems,
  forgetWebviews,
  postToWebview,
  setStatusItem,
  setWebviewMessageHandler,
  themeInfo,
} from './extras.ts';

export type PluginStatus =
  | 'static'
  | 'inactive'
  | 'activating'
  | 'active'
  | 'failed'
  | 'crashed'
  | 'blocked'
  | 'needs-approval'
  | 'disabled';

export interface PluginView {
  status: PluginStatus;
  error?: string;
  activationMs?: number;
  commands: string[];
  /** Time spent in the plugin's code (activation, commands, providers, listeners). */
  busyMs?: number;
  calls?: number;
  /** Busy time in the last minute. */
  busyLastMinuteMs?: number;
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
  'ui.postMessage': null,
  'ui.quickPick': null,
  'ui.inputBox': null,
  'ui.statusItem': null,
  'languages.setDiagnostics': null,
  'languages.clearDiagnostics': null,
  'workspace.root': null,
  // Checked per path: fs:project inside the open folder, fs:any elsewhere.
  'workspace.read': null,
  'workspace.write': null,
  'workspace.list': 'fs:project',
  'workspace.open': null,
  'build.info': null,
  'build.run': null,
  'build.peInfo': null,
  'debug.state': 'debug',
  'tasks.run': 'process:spawn',
  'tasks.progress': null,
  'network.fetch': 'network',
  'storage.get': null,
  'storage.set': null,
  'toolchains.active': null,
  'themes.active': null,
  'templates.list': null,
  'packages.search': null,
  'events.subscribe': null,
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
  events: Set<PluginEvent>;
  tests: Map<number, (r: TestResult[]) => void>;
  nextTest: number;
  progress: Map<number, TaskHandle>;
  /** (time, busy ms) samples for "busy in the last minute". */
  busySamples: [number, number][];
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

let grants: Record<string, Grant> = {};

function major(v: string): string {
  return v.split('.')[0] ?? v;
}

/** The user approved these permissions for this plugin (same major version, no new permissions). */
export function permissionsGranted(p: DiscoveredPlugin): boolean {
  if (p.bundled || p.manifest.permissions.length === 0) return true;
  const g = grants[p.manifest.id];
  return (
    !!g &&
    major(g.version) === major(p.manifest.version) &&
    p.manifest.permissions.every((x) => g.permissions.includes(x))
  );
}

export function disabledPlugins(): string[] {
  return settings.get<string[]>('plugins.disabled') ?? [];
}

function initialStatus(p: DiscoveredPlugin): Pick<PluginView, 'status' | 'error'> {
  if (disabledPlugins().includes(p.manifest.id)) return { status: 'disabled' };
  if (!p.manifest.main) return { status: 'static' };
  if (!permissionsGranted(p))
    return {
      status: 'needs-approval',
      error: tr('Requests {0}. Approve the permissions to activate it.', p.manifest.permissions.join(', ')),
    };
  return { status: 'inactive' };
}

/** Runs a plugin: the user's approval is asked for in the Plugin Manager. */
const approvalWaiters = new Map<string, Array<(ok: boolean) => void>>();

export const pluginHost = {
  /** Replace the plugin set (startup or rescan). Running workers are stopped. */
  async setPlugins(list: DiscoveredPlugin[]): Promise<void> {
    await Promise.all([...records.keys()].map((id) => this.deactivate(id)));
    records.clear();
    setViews(() => ({}));
    grants = await ipc.pluginsGrants().catch(() => ({}));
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
        events: new Set(),
        tests: new Map(),
        nextTest: 1,
        progress: new Map(),
        busySamples: [],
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
    if (status === 'disabled') return Promise.reject(new Error(`plugin '${id}' is disabled`));
    if (status === 'needs-approval') return Promise.reject(new Error(views[id]?.error ?? 'needs approval'));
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

  /** The user approved the plugin's permissions. */
  async approve(id: string): Promise<void> {
    const rec = records.get(id);
    if (!rec) throw new Error(`unknown plugin '${id}'`);
    const { version, permissions } = rec.plugin.manifest;
    await ipc.pluginsGrant(id, version, permissions);
    grants[id] = { version, permissions };
    setView(id, { status: 'inactive', error: undefined });
    for (const w of approvalWaiters.get(id) ?? []) w(true);
    approvalWaiters.delete(id);
  },

  deny(id: string): void {
    for (const w of approvalWaiters.get(id) ?? []) w(false);
    approvalWaiters.delete(id);
  },

  /** Resolves when the user approves (true) or denies (false) the plugin's permissions. */
  waitForApproval(id: string): Promise<boolean> {
    if (views[id]?.status !== 'needs-approval') return Promise.resolve(true);
    return new Promise((resolve) => {
      const list = approvalWaiters.get(id) ?? [];
      list.push(resolve);
      approvalWaiters.set(id, list);
    });
  },

  /** Run the plugin's `tests` export inside its worker. */
  async runTests(id: string): Promise<TestResult[]> {
    await this.activate(id);
    const rec = records.get(id);
    if (!rec?.worker) throw new Error(`plugin '${id}' is not running`);
    const reqId = rec.nextTest++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        rec.tests.delete(reqId);
        reject(new Error('tests timed out'));
      }, 120_000);
      rec.tests.set(reqId, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      post(rec, { type: 'runTests', reqId });
    });
  },

  /** The plugin's log lines (its Output channel). */
  logs(id: string, lines = 200): string[] {
    return (channels[channel(id)] ?? [])
      .slice(-lines)
      .map((l) => `${new Date(l.time).toISOString().slice(11, 23)} ${l.level.padEnd(5)} ${l.message}`);
  },

  broadcastSettingsChanged(keys: string[]): void {
    for (const rec of records.values()) post(rec, { type: 'settingsChanged', keys });
  },

  list(): DiscoveredPlugin[] {
    return [...records.values()].map((r) => r.plugin);
  },
};

setPluginDispatch((plugin, id, args) => pluginHost.invoke(plugin, id, args));

function emitEvent(name: Exclude<PluginEvent, 'cursor'>, data: unknown, only?: string): void {
  for (const rec of records.values()) {
    if (only && rec.plugin.manifest.id !== only) continue;
    if (!rec.events.has(name)) continue;
    if (name === 'debugStopped' && !rec.plugin.manifest.permissions.includes('debug')) continue;
    post(rec, { type: 'event', name, data } as HostToWorker);
  }
}

onDocSaved((doc) => emitEvent('fileSaved', { path: doc.path }));
setWebviewMessageHandler((plugin, panel, message) => emitEvent('webviewMessage', { panelId: panel, message }, plugin));
createRoot(() => {
  createEffect(on(currentTheme, () => emitEvent('themeChanged', themeInfo()), { defer: true }));
});
void import('../build/build.ts').then((b) =>
  b.onBuildFinished((s) =>
    emitEvent('buildFinished', {
      ok: s.ok,
      errors: s.errors,
      warnings: s.warnings,
      durationMs: s.durationMs,
      program: s.program,
    } satisfies BuildResult),
  ),
);
void import('../debug/session.ts').then((dbg) =>
  createRoot(() => {
    createEffect(
      on(
        dbg.stopTick,
        () => {
          if (dbg.debug.status !== 'stopped') return;
          if (![...records.values()].some((r) => r.events.has('debugStopped'))) return;
          void debugState().then((st) => emitEvent('debugStopped', st));
        },
        { defer: true },
      ),
    );
  }),
);

export async function debugState(): Promise<DebugState> {
  const { debug } = await import('../debug/session.ts');
  const { debugApi } = await import('../debug/api.ts');
  const st: DebugState = {
    status: debug.status,
    stopReason: debug.stopReason,
    arch: debug.arch,
    frames: debug.frames.map((f) => ({
      name: f.name,
      path: f.source?.path,
      line: f.line || undefined,
      address: f.instructionPointerReference,
    })),
    registers: {},
    disassembly: [],
  };
  if (debug.status !== 'stopped') return st;
  try {
    const regs = await debugApi.request<{
      groups: { group: string; registers: { name: string; kind: string; value: string }[] }[];
    }>('opcode/registers', { level: debug.frameIndex });
    for (const g of regs.groups)
      for (const reg of g.registers) if (reg.kind === 'int' || reg.kind === 'flags') st.registers[reg.name] = reg.value;
  } catch {}
  const pc = debug.frames[debug.frameIndex]?.instructionPointerReference;
  if (pc) {
    try {
      let from = pc;
      try {
        from = (await debugApi.request<{ address: string }>('opcode/disassemblyStart', { address: pc })).address;
      } catch {}
      const insns =
        (
          await debugApi.request<{ instructions: { address: string; instruction: string; symbol?: string }[] }>(
            'disassemble',
            { memoryReference: from, instructionCount: 200, resolveSymbols: true },
          )
        ).instructions ?? [];
      const at = Math.max(
        0,
        insns.findIndex((i) => BigInt(i.address) === BigInt(pc)),
      );
      st.disassembly = insns
        .slice(Math.max(0, at - 12), at + 20)
        .map((i) => ({ address: i.address, instruction: i.instruction, symbol: i.symbol }));
    } catch {}
  }
  return st;
}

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
    notify({ message: tr("Plugin '{0}' failed to activate", manifest.name), detail: msg, severity: 'error' });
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
  rec.events.clear();
  for (const t of rec.tests.values()) t([{ name: '(run)', ok: false, error: `plugin ${reason}`, durationMs: 0 }]);
  rec.tests.clear();
  for (const t of rec.progress.values()) t.finish('cancelled', `plugin ${reason}`);
  rec.progress.clear();
  clearStatusItems(rec.plugin.manifest.id);
  clearOwner(`plugin:${rec.plugin.manifest.id}`);
  forgetWebviews(rec.plugin.manifest.id);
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
      message: tr("Plugin '{0}' crashed. Restarting…", rec.plugin.manifest.name),
      detail: error,
      severity: 'warning',
    });
    rec.restartTimer = setTimeout(() => void pluginHost.activate(id).catch(() => {}), delay);
  } else {
    notify({
      message: tr("Plugin '{0}' crashed and was stopped", rec.plugin.manifest.name),
      detail: tr('{0}\nUse "Plugins: Reload Plugin" to try again.', error),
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
    case 'testResults':
      rec.tests.get(msg.reqId)?.(msg.results);
      rec.tests.delete(msg.reqId);
      return;
    case 'stats': {
      const now = Date.now();
      rec.busySamples = [...rec.busySamples.filter(([t]) => now - t < 60_000), [now, msg.busyMs]];
      const v = views[id];
      setView(id, {
        busyMs: (v?.busyMs ?? 0) + msg.busyMs,
        calls: (v?.calls ?? 0) + msg.calls,
        busyLastMinuteMs: rec.busySamples.reduce((a, [, b]) => a + b, 0),
      });
      return;
    }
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
      let needed = RPC_PERMISSIONS[msg.method];
      if (msg.method === 'workspace.read' || msg.method === 'workspace.write')
        needed = (await insideWorkspace(msg.params.path)) ? 'fs:project' : 'fs:any';
      if (
        needed === 'fs:project' &&
        rec.plugin.manifest.permissions.includes('fs:any') &&
        !rec.plugin.manifest.permissions.includes('fs:project')
      )
        needed = 'fs:any';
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
    case 'ui.postMessage':
      if (!manifest.contributes.panels?.some((p) => p.id === msg.params.panelId && p.webview))
        throw new Error(`'${msg.params.panelId}' is not a webview panel in contributes.panels`);
      postToWebview(manifest.id, msg.params.panelId, msg.params.message);
      return;
    case 'ui.quickPick': {
      const items = msg.params.items.map((i) => (typeof i === 'string' ? { id: i, label: i } : i));
      const picked = await showQuickPick(
        items.map((i) => ({
          id: i.id,
          value: i.id,
          label: i.label,
          ...(i.description ? { description: i.description } : {}),
        })),
        { placeholder: msg.params.placeholder ?? tr('Select an item') },
      );
      return picked?.id ?? null;
    }
    case 'ui.inputBox':
      return (await showInputBox({ prompt: msg.params.prompt, value: msg.params.value })) ?? null;
    case 'ui.statusItem':
      setStatusItem(manifest.id, msg.params);
      return;
    case 'languages.setDiagnostics':
      setFileProblems(
        await absolute(msg.params.path),
        `plugin:${manifest.id}`,
        msg.params.diagnostics.map((d) => ({
          severity: d.severity,
          message: d.message,
          line: d.range.startLine,
          column: d.range.startColumn,
          endLine: d.range.endLine,
          endColumn: d.range.endColumn,
          source: d.source ?? manifest.name,
          code: d.code,
        })),
      );
      return;
    case 'languages.clearDiagnostics':
      clearOwner(`plugin:${manifest.id}`);
      return;
    case 'workspace.root':
      return (await import('../workspace/workspace.ts')).workspace()?.root ?? null;
    case 'workspace.read':
      return (await ipc.fsRead(await absolute(msg.params.path))).text;
    case 'workspace.write': {
      const path = await absolute(msg.params.path);
      await ipc.fsWrite(path, msg.params.text, 'utf8');
      return;
    }
    case 'workspace.list': {
      const root = (await import('../workspace/workspace.ts')).workspace()?.root;
      if (!root) return [];
      const all = await ipc.fsWalk(msg.params.max ?? 20_000);
      const rel = all.map((f) => relativeTo(root, f));
      const g = msg.params.glob ? globRegex(msg.params.glob) : null;
      return g ? rel.filter((f) => g.test(f)) : rel;
    }
    case 'workspace.open': {
      const { openFile } = await import('../workspace/workspace.ts');
      await openFile(await absolute(msg.params.path), msg.params.line ? { line: msg.params.line } : undefined);
      return;
    }
    case 'build.info': {
      const { refreshInfo } = await import('../build/build.ts');
      const i = await refreshInfo();
      return {
        projectRoot: i?.project?.root ?? null,
        kind: i?.project?.kind ?? 'none',
        arch: i?.arch ?? settings.get<string>('build.architecture'),
        config: i?.config ?? settings.get<string>('build.configuration'),
        configured: !!i?.configured,
        targets: (i?.targets ?? []).map((t) => ({ name: t.name, kind: t.kind, output: t.output })),
      };
    }
    case 'build.run': {
      const { runBuild } = await import('../build/build.ts');
      const action = (['build', 'rebuild', 'clean', 'configure'] as const).find((a) => a === msg.params.action);
      if (!action) throw new Error(`unknown build action '${msg.params.action}'`);
      const s = await runBuild(action);
      if (!s) throw new Error('nothing to build, or a build is already running');
      return { ok: s.ok, errors: s.errors, warnings: s.warnings, durationMs: s.durationMs, program: s.program };
    }
    case 'build.peInfo': {
      const { buildApi } = await import('../build/api.ts');
      return buildApi.peInfo(await absolute(msg.params.file));
    }
    case 'debug.state':
      return debugState();
    case 'tasks.run': {
      const t = msg.params;
      const ch = channel(manifest.id);
      const show = t.showOutput !== false;
      const handle = startTask({ title: t.title ?? `${manifest.name}: ${t.program}` });
      if (show) append(ch, 'info', `> ${[t.program, ...(t.args ?? [])].join(' ')}${t.cwd ? `  (in ${t.cwd})` : ''}`);
      try {
        const r = await ipc.pluginProcessRun({ program: t.program, args: t.args, cwd: t.cwd, timeoutMs: t.timeoutMs });
        if (show) {
          for (const l of r.stdout.split(/\r?\n/).filter(Boolean)) append(ch, 'info', l);
          for (const l of r.stderr.split(/\r?\n/).filter(Boolean)) append(ch, r.code === 0 ? 'warn' : 'error', l);
          append(ch, r.code === 0 ? 'info' : 'error', `exit code ${r.code} (${r.durationMs} ms)`);
        }
        handle.finish(r.code === 0 ? 'done' : 'failed', tr('exit code {0}', r.code));
        return r;
      } catch (e) {
        handle.finish('failed', String(e));
        if (show) append(ch, 'error', String(e));
        throw e;
      }
    }
    case 'tasks.progress': {
      const p = msg.params;
      let h = rec.progress.get(p.id);
      if (!h) {
        h = startTask({ title: p.title ?? manifest.name });
        rec.progress.set(p.id, h);
      }
      if (p.message) h.update({ message: p.message });
      if (p.done) {
        h.finish('done');
        rec.progress.delete(p.id);
      }
      return;
    }
    case 'network.fetch':
      return ipc.pluginFetch(msg.params);
    case 'storage.get':
      return (await ipc.pluginStorageGet(manifest.id))[msg.params.key] ?? null;
    case 'storage.set':
      await ipc.pluginStorageSet(manifest.id, msg.params.key, msg.params.value);
      return;
    case 'toolchains.active': {
      const { setup } = await import('../toolchains/setup.ts');
      const cfg = setup.status?.config;
      const tools: Record<string, string> = {};
      for (const [k, v] of Object.entries(cfg?.tools ?? {})) if (v?.path) tools[k] = v.path;
      return {
        arch: settings.get<string>('build.architecture'),
        ready: setup.status?.quick.state === 'ready',
        tools,
      };
    }
    case 'themes.active':
      return themeInfo();
    case 'templates.list': {
      const { buildApi } = await import('../build/api.ts');
      return (await buildApi.templates()).map((t) => ({
        id: t.id,
        name: t.name,
        category: t.category,
        description: t.description,
      }));
    }
    case 'packages.search': {
      const { packagesApi } = await import('../packages/api.ts');
      return (await packagesApi.search(msg.params.query)).rows.map((r) => ({
        source: r.source,
        package: r.package,
        name: r.name,
        version: r.version,
        description: r.description,
      }));
    }
    case 'events.subscribe':
      if (msg.params.event === 'debugStopped' && !manifest.permissions.includes('debug'))
        throw new Error("permission 'debug' is required for debug events");
      rec.events.add(msg.params.event);
      return;
  }
}

function relativeTo(root: string, path: string): string {
  const r = root.replace(/[\\/]+$/, '');
  return path.toLowerCase().startsWith(r.toLowerCase())
    ? path
        .slice(r.length)
        .replace(/^[\\/]+/, '')
        .replace(/\\/g, '/')
    : path.replace(/\\/g, '/');
}

/** `*.c`, `src/**\/*.asm`, `**\/*.{c,h}` → RegExp over `/`-separated relative paths. */
export function globRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') re += '(';
    else if (c === '}') re += ')';
    else if (c === ',') re += '|';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^(${re})$`, 'i');
}

async function absolute(path: string): Promise<string> {
  // Tools print `C:/x/y.s` or `C:\x\y.s`: one form, so problems match editors.
  if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\')) return path.replace(/\//g, '\\');
  const root = (await import('../workspace/workspace.ts')).workspace()?.root;
  if (!root) throw new Error(`'${path}' is relative, but no folder is open`);
  return `${root.replace(/[\\/]+$/, '')}\\${path.replace(/\//g, '\\')}`;
}

async function insideWorkspace(path: string): Promise<boolean> {
  const root = (await import('../workspace/workspace.ts')).workspace()?.root;
  if (!root) return false;
  const abs = (await absolute(path)).replace(/\//g, '\\').toLowerCase();
  const r = root.replace(/[\\/]+$/, '').toLowerCase();
  // No `..` escapes: compare the normalised path.
  if (abs.split('\\').includes('..')) return false;
  return abs === r || abs.startsWith(`${r}\\`);
}

log.info('plugin host ready');
