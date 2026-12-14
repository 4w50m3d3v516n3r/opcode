/**
 * Starts contributed language servers on demand (first document of one of
 * their languages), keeps documents in sync, publishes diagnostics, and
 * restarts crashed servers with backoff (crash isolation, spec §3).
 */

import type { LanguageServerContribution } from '@opcode/api';
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createStore } from 'solid-js/store';
import { type DiscoveredPlugin, ipc } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { allDocs, type Doc, onDocClosed, onDocOpened, onDocSaved } from '../editor/documents.ts';
import { loadMonaco } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { clearOwner, type Problem, setFileProblems } from '../problems/problems.ts';
import { workspace } from '../workspace/workspace.ts';
import { LspClient, type LspRange } from './client.ts';
import { registerLspProviders } from './providers.ts';

export type ServerStatus = 'stopped' | 'starting' | 'running' | 'error';

export interface ServerView {
  name: string;
  languages: string[];
  status: ServerStatus;
  message?: string;
  progress?: string;
}

interface Server {
  plugin: string;
  contrib: LanguageServerContribution;
  key: string;
  client?: LspClient;
  starting?: Promise<LspClient | undefined>;
  opened: Set<string>;
  crashes: number[];
  stopping: boolean;
}

const servers = new Map<string, Server>();
const [views, setViews] = createStore<Record<string, ServerView>>({});

export { views as lspServers };

let listening = false;

function setView(key: string, patch: Partial<ServerView>): void {
  setViews(key, (v) => ({ ...(v as ServerView), ...patch }));
}

export function lspFileUri(path: string): string {
  return `file:///${path.replace(/\\/g, '/').replace(/^\//, '')}`
    .split('/')
    .map((seg, i) => (i < 3 ? seg : encodeURIComponent(seg).replace(/%3A/g, ':')))
    .join('/');
}

export function pathFromUri(uri: string): string {
  const p = decodeURIComponent(uri.replace(/^file:\/\/\//, ''));
  return p.replace(/\//g, '\\');
}

const SEVERITY: Problem['severity'][] = ['error', 'error', 'warning', 'info', 'hint'];

export interface LspDiagnostic {
  range: LspRange;
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
}

/** The servers' diagnostics as sent, by lower-case path: code actions need them back. */
const rawDiagnostics = new Map<string, LspDiagnostic[]>();

export function lspDiagnosticsFor(path: string): LspDiagnostic[] {
  return rawDiagnostics.get(path.toLowerCase()) ?? [];
}

/** While set, `workspace/applyEdit` requests are collected here instead of applied. */
let captured: unknown[] | null = null;

/**
 * Run `fn` (e.g. `workspace/executeCommand` of a clangd tweak) and collect
 * the edits the server asks to apply, refusing them: Opcode shows a preview
 * and applies through the refactoring engine (ADR-015 §1).
 */
export async function captureEdits(fn: () => Promise<unknown>): Promise<{ edits: unknown[]; error?: unknown }> {
  const edits: unknown[] = [];
  captured = edits;
  try {
    await fn();
    return { edits };
  } catch (error) {
    // clangd reports the refused edit as an error of the command.
    return { edits, error };
  } finally {
    captured = null;
  }
}

export function setLanguageServers(plugins: DiscoveredPlugin[]): void {
  for (const p of plugins) {
    for (const contrib of p.manifest.contributes.languageServers ?? []) {
      const key = `${p.manifest.id}/${contrib.id}`;
      if (servers.has(key)) continue;
      servers.set(key, { plugin: p.manifest.id, contrib, key, opened: new Set(), crashes: [], stopping: false });
      setViews(key, { name: contrib.name ?? contrib.id, languages: contrib.languages, status: 'stopped' });
    }
  }
}

export function serversFor(languageId: string): LspClient[] {
  return [...servers.values()]
    .filter((s) => s.contrib.languages.includes(languageId) && s.client)
    .map((s) => s.client as LspClient);
}

async function startServer(s: Server): Promise<LspClient | undefined> {
  s.starting ??= (async () => {
    const name = s.contrib.name ?? s.contrib.id;
    setView(s.key, { status: 'starting', message: undefined });
    try {
      const started = await ipc.lspStart(s.plugin, s.contrib.id);
      const client = new LspClient(s.key, name, {
        onNotification: (m, p) => onNotification(s, m, p),
        onRequest: (m, p) => onRequest(s, m, p),
      });
      s.client = client;
      const CAP: Record<string, string> = {
        hover: 'hoverProvider',
        completion: 'completionProvider',
        signatureHelp: 'signatureHelpProvider',
        definition: 'definitionProvider',
        declaration: 'declarationProvider',
        references: 'referencesProvider',
        rename: 'renameProvider',
        formatting: 'documentFormattingProvider',
        documentSymbol: 'documentSymbolProvider',
        diagnostics: 'diagnostics',
      };
      client.disabled = new Set((s.contrib.disabledFeatures ?? []).map((f) => CAP[f] ?? f));
      if (started.command) client.log(`started ${started.command}`);
      const root = workspace()?.root;
      await client.initialize(root ? lspFileUri(root) : null, started.initializationOptions);
      setView(s.key, { status: 'running' });
      const m = await loadMonaco();
      registerLspProviders(m, s.contrib.languages);
      for (const doc of allDocs()) if (s.contrib.languages.includes(doc.model.getLanguageId())) didOpen(s, doc);
      return client;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      s.client = undefined;
      setView(s.key, { status: 'error', message: msg });
      log.error(`${name}: ${msg}`);
      notify({
        message: tr('{0} is not available', name),
        detail: msg,
        severity: 'warning',
        source: tr('Language servers'),
      });
      return undefined;
    } finally {
      s.starting = undefined;
    }
  })();
  return s.starting;
}

function didOpen(s: Server, doc: Doc): void {
  if (!s.client || s.opened.has(doc.uri)) return;
  s.opened.add(doc.uri);
  s.client.notify('textDocument/didOpen', {
    textDocument: {
      uri: lspFileUri(doc.path),
      languageId: doc.model.getLanguageId(),
      version: doc.model.getVersionId(),
      text: doc.model.getValue(),
    },
  });
}

export function lspUriFor(doc: Doc): string {
  return lspFileUri(doc.path);
}

function onNotification(s: Server, method: string, params: unknown): void {
  const client = s.client;
  if (!client) return;
  switch (method) {
    case 'textDocument/publishDiagnostics': {
      if (client.disabled.has('diagnostics')) break;
      const p = params as { uri: string; diagnostics: LspDiagnostic[] };
      const path = pathFromUri(p.uri);
      rawDiagnostics.set(path.toLowerCase(), p.diagnostics);
      const items: Problem[] = p.diagnostics.map((d) => ({
        severity: SEVERITY[d.severity ?? 1] ?? 'error',
        message: d.message,
        line: d.range.start.line + 1,
        column: d.range.start.character + 1,
        endLine: d.range.end.line + 1,
        endColumn: d.range.end.character + 1,
        source: d.source ?? client.name,
        code: d.code === undefined ? undefined : String(d.code),
      }));
      setFileProblems(path, s.key, items);
      void setMarkers(path, s.key, items);
      break;
    }
    case 'window/logMessage':
    case 'window/showMessage': {
      const p = params as { type: number; message: string };
      client.log(p.message, p.type === 1 ? 'error' : p.type === 2 ? 'warn' : 'info');
      // Only errors interrupt the user; warnings ("no config file found") go to the server's output channel.
      if (method === 'window/showMessage' && p.type === 1)
        notify({ message: p.message, severity: 'error', source: client.name });
      break;
    }
    case '$/progress': {
      const p = params as { value?: { kind: string; title?: string; message?: string; percentage?: number } };
      const v = p.value;
      if (!v) break;
      if (v.kind === 'end') setView(s.key, { progress: undefined });
      else
        setView(s.key, {
          progress: [v.title, v.message, v.percentage !== undefined ? `${v.percentage}%` : '']
            .filter(Boolean)
            .join(' '),
        });
      break;
    }
  }
}

async function onRequest(s: Server, method: string, params: unknown): Promise<unknown> {
  switch (method) {
    case 'workspace/configuration':
      return ((params as { items: unknown[] }).items ?? []).map(() => null);
    case 'workspace/workspaceFolders': {
      const root = workspace()?.root;
      return root ? [{ uri: lspFileUri(root), name: workspace()?.name }] : null;
    }
    case 'window/workDoneProgress/create':
    case 'client/registerCapability':
    case 'client/unregisterCapability':
    case 'window/showMessageRequest':
      return null;
    case 'workspace/applyEdit': {
      if (captured) {
        captured.push((params as { edit: unknown }).edit);
        return { applied: false, failureReason: tr('Opcode shows a preview first') };
      }
      const { applyWorkspaceEdit } = await import('./providers.ts');
      await applyWorkspaceEdit((params as { edit: unknown }).edit as never);
      return { applied: true };
    }
    default:
      s.client?.log(`unhandled request ${method}`, 'warn');
      throw new Error(`unsupported: ${method}`);
  }
}

async function setMarkers(path: string, owner: string, items: Problem[]): Promise<void> {
  const m = await loadMonaco();
  const model = m.editor.getModel(m.Uri.file(path));
  if (!model) return;
  const sev = {
    error: m.MarkerSeverity.Error,
    warning: m.MarkerSeverity.Warning,
    info: m.MarkerSeverity.Info,
    hint: m.MarkerSeverity.Hint,
  };
  m.editor.setModelMarkers(
    model,
    owner,
    items.map((p) => ({
      severity: sev[p.severity],
      message: p.message,
      startLineNumber: p.line,
      startColumn: p.column,
      endLineNumber: p.endLine,
      endColumn: p.endColumn,
      source: p.source,
      code: p.code,
    })) as Monaco.editor.IMarkerData[],
  );
}

function handleExit(key: string, code: number | null): void {
  const s = servers.get(key);
  if (!s) return;
  const name = s.contrib.name ?? s.contrib.id;
  s.client?.failAll(`${name} exited`);
  s.client = undefined;
  s.opened.clear();
  clearOwner(key);
  if (s.stopping) {
    s.stopping = false;
    setView(key, { status: 'stopped', progress: undefined });
    return;
  }
  const now = Date.now();
  s.crashes = [...s.crashes.filter((t) => now - t < 60_000), now];
  const delay = [1000, 2000, 4000][s.crashes.length - 1];
  if (delay === undefined) {
    setView(key, {
      status: 'error',
      message: tr('crashed repeatedly (last exit code {0})', code),
      progress: undefined,
    });
    notify({
      message: tr('{0} keeps crashing and was stopped', name),
      detail: tr('Exit code {0}. Use "Language Servers: Restart" to try again.', code),
      severity: 'error',
    });
    return;
  }
  setView(key, { status: 'starting', message: tr('restarting after exit code {0}', code), progress: undefined });
  log.warn(`${name} exited (code ${code}); restarting in ${delay} ms`);
  setTimeout(() => void startServer(s), delay);
}

export async function restartServers(): Promise<void> {
  for (const s of servers.values()) {
    s.crashes = [];
    if (s.client) {
      s.stopping = true;
      await ipc.lspStop(s.key);
      handleExit(s.key, null);
    }
  }
  for (const doc of allDocs()) await ensureForDoc(doc);
}

async function ensureForDoc(doc: Doc): Promise<void> {
  const lang = doc.model.getLanguageId();
  for (const s of servers.values()) {
    if (!s.contrib.languages.includes(lang)) continue;
    if (views[s.key]?.status === 'error' && !s.starting) continue; // do not spam a missing server
    const client = s.client ?? (await startServer(s));
    if (client) didOpen(s, doc);
  }
}

export async function initLsp(): Promise<void> {
  if (listening) return;
  listening = true;
  await ipc.onLspMessage((key, msg) => servers.get(key)?.client?.handle(msg as never));
  await ipc.onLspStderr((key, line) => servers.get(key)?.client?.log(line));
  await ipc.onLspExit((key, code) => handleExit(key, code));

  onDocOpened((doc) => {
    // After the first paint: didOpen copies and serialises the whole text
    // (4 MB for a 100k-line file) and must not delay showing it.
    setTimeout(() => void ensureForDoc(doc), 0);
    doc.model.onDidChangeContent((e) => {
      for (const s of servers.values()) {
        if (!s.client || !s.opened.has(doc.uri)) continue;
        s.client.notify('textDocument/didChange', {
          textDocument: { uri: lspFileUri(doc.path), version: doc.model.getVersionId() },
          contentChanges: e.changes.map((c) => ({
            range: {
              start: { line: c.range.startLineNumber - 1, character: c.range.startColumn - 1 },
              end: { line: c.range.endLineNumber - 1, character: c.range.endColumn - 1 },
            },
            rangeLength: c.rangeLength,
            text: c.text,
          })),
        });
      }
    });
  });
  onDocSaved((doc) => {
    for (const s of servers.values())
      if (s.client && s.opened.has(doc.uri))
        s.client.notify('textDocument/didSave', { textDocument: { uri: lspFileUri(doc.path) } });
  });
  onDocClosed((doc) => {
    for (const s of servers.values()) {
      if (!s.client || !s.opened.delete(doc.uri)) continue;
      s.client.notify('textDocument/didClose', { textDocument: { uri: lspFileUri(doc.path) } });
    }
    // Diagnostics for closed files stay in the Problems panel; markers go with the model.
  });
}
