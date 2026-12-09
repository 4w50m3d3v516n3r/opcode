/**
 * Refactorings in the UI (ADR-015, ADR-017): ask the language server for an
 * edit, turn it into a plan in the core, show it in the Refactoring Preview,
 * apply it as one step, undo/redo it across files.
 */
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createStore } from 'solid-js/store';
import { notify } from '../core/notifications.ts';
import { allDocs, closeDocument, type Doc, getDoc, keyOf } from '../editor/documents.ts';
import { activeDoc } from '../editor/editorHost.ts';
import type { LspClient, LspRange } from '../lsp/client.ts';
import { captureEdits, lspDiagnosticsFor, lspFileUri, pathFromUri, serversFor } from '../lsp/manager.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { EDITOR_PREFIX, openFile } from '../workspace/workspace.ts';
import { type Applied, type Buffer, type Note, type PlanRequest, type RefactorPlan, refactorApi } from './api.ts';

export const PREVIEW_PANEL = 'refactor-preview';

interface PreviewState {
  plan: RefactorPlan | null;
  /** The pre-apply parse check is running. */
  checking: boolean;
  applying: boolean;
  /** The file shown in the diff, and the line to reveal in it. */
  file: string | null;
  line: number | null;
  error: string | null;
}

const [preview, setPreview] = createStore<PreviewState>({
  plan: null,
  checking: false,
  applying: false,
  file: null,
  line: null,
  error: null,
});

export { preview };

export function showFile(path: string, line?: number): void {
  setPreview({ file: path, line: line ?? null });
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Known problems of the language server's refactorings (golden tests, ADR-018). */
const KNOWN_DEFECTS: Record<string, string> = {
  'clangd.ExpandDeducedType':
    'clangd 22 can drop namespace qualifiers here (geo::Point becomes Point): check the written type.',
};

/** Open editor buffers among `paths` (all open ones when `paths` is absent). */
export function buffersFor(paths?: Iterable<string>): Buffer[] {
  const docs = paths ? [...paths].map((p) => getDoc(p)).filter((d): d is Doc => !!d) : allDocs();
  const seen = new Set<string>();
  return docs
    .filter((d) => !seen.has(keyOf(d.path)) && seen.add(keyOf(d.path)))
    .map((d) => ({ path: d.path, text: d.model.getValue() }));
}

/** The files an LSP WorkspaceEdit touches. */
function editPaths(edit: unknown): string[] {
  const e = edit as {
    changes?: Record<string, unknown>;
    documentChanges?: { textDocument?: { uri: string }; uri?: string; oldUri?: string; newUri?: string }[];
  };
  const uris = [
    ...Object.keys(e.changes ?? {}),
    ...(e.documentChanges ?? []).flatMap((d) => [d.textDocument?.uri, d.uri, d.oldUri, d.newUri]),
  ];
  return uris.filter((u): u is string => !!u && u.startsWith('file:')).map(pathFromUri);
}

/** Plan an edit and show it in the preview; then run the parse check. */
export async function planAndPreview(request: PlanRequest, edit: unknown): Promise<void> {
  const defect = KNOWN_DEFECTS[request.kind];
  const warnings: Note[] = [...(request.warnings ?? [])];
  if (defect) warnings.push({ code: 'knownDefect', message: defect, path: null });
  const old = preview.plan;
  origin = activeDoc()?.path ?? origin;
  const plan = await refactorApi.plan({ ...request, warnings }, edit, buffersFor(editPaths(edit)));
  if (old) void refactorApi.discard(old.id).catch(() => {});
  const first = plan.files[0];
  setPreview({
    plan,
    checking: true,
    applying: false,
    error: null,
    file: first?.path ?? null,
    line: first?.edits[0] ? first.edits[0].range.start.line + 1 : null,
  });
  layoutActions.reveal(PREVIEW_PANEL);
  try {
    const checked = await refactorApi.check(plan.id, buffersFor());
    if (preview.plan?.id === plan.id) setPreview('plan', checked);
  } catch (e) {
    if (preview.plan?.id === plan.id) setPreview('error', message(e));
  } finally {
    if (preview.plan?.id === plan.id) setPreview('checking', false);
  }
}

export async function setSelected(ids: number[] | null): Promise<void> {
  const plan = preview.plan;
  if (!plan) return;
  try {
    setPreview('plan', await refactorApi.select(plan.id, ids));
  } catch (e) {
    setPreview('error', message(e));
  }
}

/** Forget the previewed plan (its tab was closed). */
export function discardPreview(): void {
  const plan = preview.plan;
  if (plan) void refactorApi.discard(plan.id).catch(() => {});
  setPreview({ plan: null, checking: false, applying: false, error: null, file: null, line: null });
}

/** The editor a refactoring started in: shown again when the preview closes. */
let origin: string | undefined;

function closePreview(): void {
  layoutActions.close(PREVIEW_PANEL);
  if (origin && getDoc(origin)) void openFile(origin);
}

export function cancelPreview(): void {
  discardPreview();
  closePreview();
}

/** Model versions right after the last refactoring changed them: Ctrl+Z there undoes the refactoring. */
let lastApplied = new Map<string, number>();

/** Replace a model's text in one undoable edit, touching only the changed middle. */
function replaceText(model: Monaco.editor.ITextModel, text: string): void {
  const old = model.getValue();
  if (old === text) return;
  let start = 0;
  const max = Math.min(old.length, text.length);
  while (start < max && old.charCodeAt(start) === text.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && old.charCodeAt(old.length - 1 - end) === text.charCodeAt(text.length - 1 - end)) end++;
  // Never split a surrogate pair.
  if (start > 0 && /[\uD800-\uDBFF]/.test(old[start - 1] ?? '')) start--;
  if (end > 0 && /[\uDC00-\uDFFF]/.test(old[old.length - end] ?? '')) end--;
  const a = model.getPositionAt(start);
  const b = model.getPositionAt(old.length - end);
  model.pushStackElement();
  model.pushEditOperations(
    [],
    [
      {
        range: {
          startLineNumber: a.lineNumber,
          startColumn: a.column,
          endLineNumber: b.lineNumber,
          endColumn: b.column,
        },
        text: text.slice(start, text.length - end),
      },
    ],
    () => null,
  );
  model.pushStackElement();
}

function applyOutcome(applied: Applied, rememberForUndo: boolean): void {
  const versions = new Map<string, number>();
  for (const b of applied.outcome.buffers) {
    const doc = getDoc(b.path);
    if (!doc) continue;
    replaceText(doc.model, b.text);
    versions.set(keyOf(b.path), doc.model.getAlternativeVersionId());
  }
  for (const p of applied.outcome.removed) {
    if (getDoc(p)) {
      layoutActions.close(EDITOR_PREFIX + p);
      closeDocument(p);
    }
  }
  lastApplied = rememberForUndo ? versions : new Map();
}

export async function applyPreview(): Promise<void> {
  const plan = preview.plan;
  if (!plan || preview.applying) return;
  setPreview({ applying: true, error: null });
  try {
    const paths = plan.files.map((f) => f.path);
    const applied = await refactorApi.apply(plan.id, buffersFor(paths));
    applyOutcome(applied, true);
    setPreview({ plan: null, checking: false, applying: false, error: null, file: null, line: null });
    closePreview();
    const n = paths.length;
    notify({
      message: `${applied.title}: ${n} file${n === 1 ? '' : 's'} changed`,
      detail: 'Edit > Undo Refactoring reverts all of it.',
      severity: 'info',
      source: 'Refactoring',
    });
  } catch (e) {
    setPreview({ applying: false, error: message(e) });
  }
}

/** Undo (or redo) the last refactoring in every file it changed. */
export async function undoRefactoring(redo = false): Promise<boolean> {
  const h = await refactorApi.history();
  const paths = redo ? h.redoPaths : h.undoPaths;
  if (!(redo ? h.redo : h.undo)) {
    notify({ message: `Nothing to ${redo ? 'redo' : 'undo'}`, severity: 'info', source: 'Refactoring' });
    return false;
  }
  try {
    const r = redo ? await refactorApi.redo(buffersFor(paths)) : await refactorApi.undo(buffersFor(paths));
    if (!r) return false;
    applyOutcome(r, redo);
    notify({ message: `${redo ? 'Redid' : 'Undid'}: ${r.title}`, severity: 'info', source: 'Refactoring' });
    return true;
  } catch (e) {
    notify({
      message: `Could not ${redo ? 'redo' : 'undo'} the refactoring`,
      detail: message(e),
      severity: 'warning',
      source: 'Refactoring',
    });
    return false;
  }
}

/** Ctrl+Z in the editor: the whole refactoring if it was the model's last change. */
export async function smartUndo(ed: Monaco.editor.ICodeEditor): Promise<void> {
  const model = ed.getModel();
  const doc = model ? allDocs().find((d) => d.model === model) : undefined;
  const v = doc ? lastApplied.get(keyOf(doc.path)) : undefined;
  if (model && v !== undefined && model.getAlternativeVersionId() === v) {
    lastApplied = new Map();
    if (await undoRefactoring(false)) return;
  }
  ed.trigger('keyboard', 'undo', null);
}

// ---------------------------------------------------------------------------
// Language-server actions

export interface LspCodeAction {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  diagnostics?: unknown[];
  edit?: unknown;
  command?: { title: string; command: string; arguments?: unknown[] };
  disabled?: { reason: string };
}

function lspClient(doc: Doc, capability: string): LspClient | undefined {
  return serversFor(doc.model.getLanguageId()).find((c) => !!c.capabilities[capability] && !c.disabled.has(capability));
}

/** Code actions at a range, ranked: preferred fixes, fixes, then refactorings. */
export async function codeActionsAt(doc: Doc, range: LspRange): Promise<LspCodeAction[]> {
  const client = lspClient(doc, 'codeActionProvider');
  if (!client) return [];
  const overlaps = (r: LspRange) =>
    !(
      r.end.line < range.start.line ||
      (r.end.line === range.start.line && r.end.character < range.start.character) ||
      r.start.line > range.end.line ||
      (r.start.line === range.end.line && r.start.character > range.end.character)
    );
  const diagnostics = lspDiagnosticsFor(doc.path).filter((d) => overlaps(d.range));
  const raw = await client.request<
    (LspCodeAction | { title: string; command: string; arguments?: unknown[] })[] | null
  >('textDocument/codeAction', {
    textDocument: { uri: lspFileUri(doc.path) },
    range,
    context: { diagnostics, triggerKind: 1 },
  });
  const actions: LspCodeAction[] = (raw ?? []).map((a) =>
    typeof (a as { command?: unknown }).command === 'string'
      ? { title: a.title, command: a as { title: string; command: string; arguments?: unknown[] } }
      : (a as LspCodeAction),
  );
  const rank = (a: LspCodeAction) => (a.isPreferred ? 0 : a.kind?.startsWith('quickfix') ? 1 : 2);
  return actions.filter((a) => !a.disabled && a.kind !== 'info').sort((a, b) => rank(a) - rank(b));
}

function tweakId(a: LspCodeAction): string | undefined {
  const arg = a.command?.arguments?.[0] as { tweakID?: string } | undefined;
  return arg?.tweakID;
}

/** Run a code action through the preview. */
export async function runCodeAction(doc: Doc, action: LspCodeAction): Promise<void> {
  const client = lspClient(doc, 'codeActionProvider');
  if (!client) return;
  const tweak = tweakId(action);
  const kind = tweak ? `clangd.${tweak}` : action.kind?.startsWith('quickfix') ? 'fix' : (action.kind ?? 'action');
  let edit = action.edit;
  if (!edit && action.command) {
    const cmd = action.command;
    const r = await captureEdits(() =>
      client.request('workspace/executeCommand', { command: cmd.command, arguments: cmd.arguments }),
    );
    edit = r.edits[0];
    if (!edit) throw new Error(r.error ? message(r.error) : `${action.title}: the language server made no change`);
  }
  if (!edit) throw new Error(`${action.title}: the language server made no change`);
  await planAndPreview(
    {
      kind,
      title: action.title,
      source: 'clangd',
      params: { tweak, uri: lspFileUri(doc.path) },
      atomic: true,
    },
    edit,
  );
}

/** Rename the symbol at a position through the preview. */
export async function renameAt(doc: Doc, line: number, character: number, oldName: string, newName: string) {
  const client = lspClient(doc, 'renameProvider');
  if (!client) throw new Error('No language server can rename symbols in this file.');
  const edit = await client.request('textDocument/rename', {
    textDocument: { uri: lspFileUri(doc.path) },
    position: { line, character },
    newName,
  });
  if (!edit) throw new Error(`'${oldName}' cannot be renamed here.`);
  await planAndPreview(
    { kind: 'rename', title: `Rename '${oldName}' to '${newName}'`, source: 'clangd', params: { oldName, newName } },
    edit,
  );
}

export function canRename(doc: Doc): boolean {
  return !!lspClient(doc, 'renameProvider');
}
