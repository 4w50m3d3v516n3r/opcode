/**
 * Refactorings in the UI (ADR-015, ADR-017): ask the language server for an
 * edit, turn it into a plan in the core, show it in the Refactoring Preview,
 * apply it as one step, undo/redo it across files.
 */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createStore } from 'solid-js/store';
import type { BuildSummary } from '../build/api.ts';
import { build, refreshInfo, runBuild } from '../build/build.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { startTask } from '../core/tasks.ts';
import {
  allDocs,
  closeDocument,
  type Doc,
  getDoc,
  isDirty,
  keepClean,
  keyOf,
  saveDocument,
} from '../editor/documents.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { mark, tr, trn } from '../i18n/i18n.ts';
import type { LspClient, LspPosition, LspRange } from '../lsp/client.ts';
import { captureEdits, lspDiagnosticsFor, lspFileUri, pathFromUri, serversFor } from '../lsp/manager.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { showQuickPick } from '../workbench/palette.ts';
import { basename, EDITOR_PREFIX, openFile } from '../workspace/workspace.ts';
import {
  type Applied,
  type Buffer,
  type ConvertSpec,
  type Note,
  type ParameterObjectSpec,
  type PlanRequest,
  type RefactorPlan,
  type RenameOptions,
  type RenameRequest,
  refactorApi,
  type SignatureDescription,
  type SignatureSpec,
} from './api.ts';
import { type ClassDescription, type ClassMode, MODE_TITLES, openClassDialog } from './classes.ts';
import { formsFor, openConstantDialog } from './constant.ts';
import { openFieldDialog } from './field.ts';
import { draftOf, openParameterObjectDialog, openSignatureDialog, specOf } from './signature.ts';
import { newFailures } from './verify.ts';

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
  /** The plan was applied: the preview shows its failed verification. */
  applied: boolean;
  verify: Verification | null;
  /** An engine rename's options (the preview's toggles), and whether it is
   * being planned again with changed options. */
  renameOptions: RenameOptions | null;
  replanning: boolean;
}

/** A verification after apply that found new failures (ADR-018). */
export interface Verification {
  level: 'build' | 'test';
  failures: string[];
  rollingBack: boolean;
}

const [preview, setPreview] = createStore<PreviewState>({
  plan: null,
  checking: false,
  applying: false,
  file: null,
  line: null,
  error: null,
  applied: false,
  verify: null,
  renameOptions: null,
  replanning: false,
});

export { preview };

export function showFile(path: string, line?: number): void {
  setPreview({ file: path, line: line ?? null });
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Known problems of the language server's refactorings (golden tests, ADR-018). */
const KNOWN_DEFECTS: Record<string, string> = {
  'clangd.ExpandDeducedType': mark(
    'clangd 22 can drop namespace qualifiers here (geo::Point becomes Point): check the written type.',
  ),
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
  const known = KNOWN_DEFECTS[request.kind];
  const defect = known && tr(known);
  const warnings: Note[] = [...(request.warnings ?? [])];
  if (defect) warnings.push({ code: 'knownDefect', message: defect, path: null });
  origin = activeDoc()?.path ?? origin;
  const plan = await refactorApi.plan({ ...request, warnings }, edit, buffersFor(editPaths(edit)));
  await showPlan(plan, true);
}

/** Show a plan in the preview; `check`: run the parse check (the engine's own
 * plans come checked). */
async function showPlan(plan: RefactorPlan, check: boolean): Promise<void> {
  const old = preview.plan;
  if (old && old.id !== plan.id && !preview.applied) void refactorApi.discard(old.id).catch(() => {});
  const first = plan.files[0];
  setPreview({
    plan,
    applied: false,
    verify: null,
    renameOptions:
      plan.kind === 'rename' && plan.source === 'engine' && lastRename ? optionsOf(lastRename.request) : null,
    checking: check,
    applying: false,
    error: null,
    file: first?.path ?? null,
    line: first?.edits[0] ? first.edits[0].range.start.line + 1 : null,
  });
  layoutActions.reveal(PREVIEW_PANEL);
  if (!check) return;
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
    return;
  }
  // The checked text changed: check it again.
  setPreview('checking', true);
  try {
    const checked = await refactorApi.check(plan.id, buffersFor());
    if (preview.plan?.id === plan.id) setPreview('plan', checked);
  } catch {
    // The plan keeps its previous result.
  } finally {
    if (preview.plan?.id === plan.id) setPreview('checking', false);
  }
}

/** Forget the previewed plan (its tab was closed). */
export function discardPreview(): void {
  const plan = preview.plan;
  if (plan && !preview.applied) void refactorApi.discard(plan.id).catch(() => {});
  setPreview({
    plan: null,
    checking: false,
    applying: false,
    error: null,
    file: null,
    line: null,
    applied: false,
    verify: null,
    renameOptions: null,
  });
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

/** The text of open files a refactoring changed while they were clean, and
 * their save point then: an undo that restores that text (with no save in
 * between) leaves the file clean again. */
const cleanTexts = new Map<string, { text: string; saved: number }>();

function applyOutcome(applied: Applied, rememberForUndo: boolean): void {
  const versions = new Map<string, number>();
  const follow = (applied.outcome.moved ?? []).filter((m) => getDoc(m.from)).map((m) => m.to);
  for (const b of applied.outcome.buffers) {
    const doc = getDoc(b.path);
    if (!doc) continue;
    const k = keyOf(b.path);
    const clean = cleanTexts.get(k);
    if (!isDirty(b.path)) cleanTexts.set(k, { text: doc.model.getValue(), saved: doc.savedVersion });
    replaceText(doc.model, b.text);
    if (clean && clean.text === b.text && clean.saved === doc.savedVersion) keepClean(doc, true);
    versions.set(k, doc.model.getAlternativeVersionId());
  }
  for (const p of applied.outcome.removed) {
    if (getDoc(p)) {
      layoutActions.close(EDITOR_PREFIX + p);
      closeDocument(p);
    }
  }
  lastApplied = rememberForUndo ? versions : new Map();
  for (const p of follow) void openFile(p);
}

export async function applyPreview(): Promise<void> {
  const plan = preview.plan;
  if (!plan || preview.applying || preview.applied) return;
  setPreview({ applying: true, error: null });
  if (!(await checkpoint(plan))) {
    setPreview('applying', false);
    return;
  }
  try {
    const before = build.last;
    const paths = plan.files.map((f) => f.path);
    const applied = await refactorApi.apply(plan.id, buffersFor(paths));
    applyOutcome(applied, true);
    discardPreview();
    closePreview();
    const n = paths.length;
    notify({
      message: `${applied.title}: ${trn(n, '{0} file changed', '{0} files changed')}`,
      detail: tr('Edit > Undo Refactoring reverts all of it.'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    void verifyApplied(plan, before);
  } catch (e) {
    setPreview({ applying: false, error: message(e) });
  }
}

/** Before a refactoring that changes many files while the git work tree has
 * uncommitted changes: offer a checkpoint. False: the user cancelled. */
async function checkpoint(plan: RefactorPlan): Promise<boolean> {
  const min = settings.get<number>('refactor.checkpointFiles') ?? 5;
  if (!min || plan.files.length < min) return true;
  const n = await refactorApi.gitUncommitted().catch(() => null);
  if (!n) return true;
  type Choice = 'stash' | 'commit' | 'none';
  const pick = await showQuickPick<Choice>(
    [
      {
        id: 'stash',
        label: tr('Save a stash entry and continue'),
        description: tr('Your changes stay in the working tree; git stash apply restores them'),
        value: 'stash',
      },
      { id: 'commit', label: tr('Commit the changes (WIP) and continue'), value: 'commit' },
      { id: 'none', label: tr('Continue without a checkpoint'), value: 'none' },
    ],
    {
      placeholder: trn(
        n,
        '{0} uncommitted file: make a git checkpoint before changing {1} files?',
        '{0} uncommitted files: make a git checkpoint before changing {1} files?',
        plan.files.length,
      ),
    },
  );
  if (!pick) return false;
  if (pick.value === 'none') return true;
  try {
    const id = await refactorApi.gitCheckpoint(pick.value, `Before refactoring: ${plan.title}`);
    notify({
      message: pick.value === 'stash' ? tr('Saved a git stash entry') : tr('Committed the changes (WIP)'),
      detail: tr('{0}: before {1}', id.slice(0, 10), plan.title),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return true;
  } catch (e) {
    notify({
      message: tr('No git checkpoint was made'),
      detail: message(e),
      severity: 'warning',
      source: tr('Refactoring'),
    });
    return false;
  }
}

/** Build (and test) after a refactoring at the build or test level; on a new
 * failure show it with the diff and offer Roll back (ADR-018). */
async function verifyApplied(plan: RefactorPlan, before: BuildSummary | null): Promise<void> {
  const level = plan.verification;
  if (level === 'parse' || settings.get<boolean>('refactor.verifyAfterApply') === false) return;
  // Only projects build as a whole: a quick project builds one file.
  const kind = (build.info ?? (await refreshInfo()))?.project?.kind;
  if (kind !== 'cmake' && kind !== 'makefile') return;
  const summary = await runBuild(level === 'test' ? 'test' : 'build');
  if (!summary || summary.cancelled || (!summary.ok && summary.message)) {
    notify({
      message: tr('{0}: not verified', plan.title),
      detail: summary?.message ?? tr('The build did not run.'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  const failures = newFailures(before, summary, level === 'test');
  if (failures.length === 0) {
    notify({
      message: tr('{0}: verified', plan.title),
      detail: level === 'test' ? tr('The build and the tests pass as before.') : tr('The build has no new errors.'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  if (preview.plan && !preview.applied) {
    // Another refactoring is being previewed: do not replace it.
    notify({
      message: `${plan.title}: ${trn(failures.length, '{0} new failure', '{0} new failures')}`,
      detail: tr('{0}\nEdit > Refactor > Undo Refactoring reverts it.', failures.slice(0, 5).join('\n')),
      severity: 'warning',
      source: tr('Refactoring'),
    });
    return;
  }
  const first = plan.files[0];
  setPreview({
    plan,
    applied: true,
    verify: { level, failures, rollingBack: false },
    checking: false,
    applying: false,
    error: null,
    file: first?.path ?? null,
    line: first?.edits[0] ? first.edits[0].range.start.line + 1 : null,
  });
  layoutActions.reveal(PREVIEW_PANEL);
}

/** Roll back the applied refactoring whose verification failed: undo it and
 * save the files the verification saved. */
export async function rollbackApplied(): Promise<void> {
  const plan = preview.plan;
  if (!plan || !preview.applied || preview.verify?.rollingBack) return;
  const h = await refactorApi.history();
  if (h.undo !== plan.title) {
    setPreview('error', tr('Another refactoring was applied after this one: undo that one first.'));
    return;
  }
  setPreview('verify', 'rollingBack', true);
  if (await undoRefactoring()) {
    for (const f of plan.files) if (getDoc(f.path)) await saveDocument(f.path);
    discardPreview();
    closePreview();
  } else {
    setPreview('verify', 'rollingBack', false);
  }
}

/** Keep the applied refactoring despite its failed verification. */
export function keepApplied(): void {
  discardPreview();
  closePreview();
}

/** Apply a plan without the preview (inline rename of a Safe plan). */
export async function applyPlan(plan: RefactorPlan): Promise<void> {
  if (!(await checkpoint(plan))) {
    await showPlan(plan, false);
    return;
  }
  const before = build.last;
  const paths = plan.files.map((f) => f.path);
  const applied = await refactorApi.apply(plan.id, buffersFor(paths));
  applyOutcome(applied, true);
  void verifyApplied(plan, before);
  const n = paths.length;
  notify({
    message: `${applied.title}: ${trn(n, '{0} file changed', '{0} files changed')}`,
    detail: tr('Ctrl+Z or Edit > Undo Refactoring reverts all of it.'),
    severity: 'info',
    source: tr('Refactoring'),
  });
}

/** Show a plan made elsewhere (inline rename) in the preview. */
export function previewPlan(plan: RefactorPlan): Promise<void> {
  return showPlan(plan, false);
}

/** Occurrences of the symbol at a position in its file (clangd's document
 * highlights), and the files clangd knows it is used in. */
export async function occurrencesAt(
  doc: Doc,
  line: number,
  character: number,
): Promise<{ ranges: LspRange[]; files: Map<string, number> }> {
  const client = lspClient(doc, 'referencesProvider');
  const params = { textDocument: { uri: lspFileUri(doc.path) }, position: { line, character } };
  const [highlights, refs] = await Promise.all([
    client?.request('textDocument/documentHighlight', params).catch(() => null),
    client?.request('textDocument/references', { ...params, context: { includeDeclaration: true } }).catch(() => null),
  ]);
  const files = new Map<string, number>();
  for (const r of (refs as { uri: string }[] | null) ?? []) {
    const p = pathFromUri(r.uri);
    files.set(keyOf(p), (files.get(keyOf(p)) ?? 0) + 1);
  }
  return { ranges: ((highlights as { range: LspRange }[] | null) ?? []).map((h) => h.range), files };
}

/** Undo (or redo) the last refactoring in every file it changed. */
export async function undoRefactoring(redo = false): Promise<boolean> {
  const h = await refactorApi.history();
  const paths = redo ? h.redoPaths : h.undoPaths;
  if (!(redo ? h.redo : h.undo)) {
    notify({
      message: redo ? tr('Nothing to redo') : tr('Nothing to undo'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return false;
  }
  try {
    const r = redo ? await refactorApi.redo(buffersFor(paths)) : await refactorApi.undo(buffersFor(paths));
    if (!r) return false;
    applyOutcome(r, redo);
    notify({
      message: redo ? tr('Redid: {0}', r.title) : tr('Undid: {0}', r.title),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return true;
  } catch (e) {
    notify({
      message: redo ? tr('Could not redo the refactoring') : tr('Could not undo the refactoring'),
      detail: message(e),
      severity: 'warning',
      source: tr('Refactoring'),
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
    if (!edit)
      throw new Error(r.error ? message(r.error) : tr('{0}: the language server made no change', action.title));
  }
  if (!edit) throw new Error(tr('{0}: the language server made no change', action.title));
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
/** The last engine rename, so the preview can run it again with other options. */
let lastRename: { request: RenameRequest; oldName: string } | null = null;

/** The options of the engine rename shown in the preview (reactive). */
export function lastRenameOptions(): RenameOptions | null {
  return preview.renameOptions;
}

const optionsOf = (r: RenameRequest): RenameOptions => ({
  overloads: r.overloads,
  comments: r.comments,
  strings: r.strings,
});

/** Rename through the engine (ADR-019): clangd's references are the
 * candidate files; without the engine, clangd's own rename. Returns the plan
 * (also shown in the preview unless `show` is false). */
export async function renameAt(
  doc: Doc,
  line: number,
  character: number,
  oldName: string,
  newName: string,
  options: Partial<RenameOptions> = {},
  show = true,
): Promise<RefactorPlan | null> {
  const client = lspClient(doc, 'renameProvider');
  const position = { line, character };
  let files: string[] = [];
  if (client) {
    const refs = (await client
      .request('textDocument/references', {
        textDocument: { uri: lspFileUri(doc.path) },
        position,
        context: { includeDeclaration: true },
      })
      .catch(() => null)) as { uri: string }[] | null;
    files = [...new Set((refs ?? []).map((r) => pathFromUri(r.uri)))];
  }
  const request: RenameRequest = {
    file: doc.path,
    position,
    newName,
    files,
    overloads: options.overloads ?? false,
    comments: options.comments ?? false,
    strings: options.strings ?? false,
  };
  const task = startTask({
    title: tr("Rename '{0}'", oldName),
    message: tr('Checking {0} files…', files.length || 'the'),
  });
  try {
    origin = activeDoc()?.path ?? origin;
    const plan = await refactorApi.rename(request, buffersFor());
    task.finish('done');
    lastRename = { request, oldName };
    if (show) await showPlan(plan, false);
    return plan;
  } catch (e) {
    if (message(e) !== 'no-engine') {
      task.finish('failed', message(e));
      throw e;
    }
    task.finish('done');
  }
  lastRename = null;
  if (!client) throw new Error(tr('No language server can rename symbols in this file.'));
  const edit = await client.request('textDocument/rename', {
    textDocument: { uri: lspFileUri(doc.path) },
    position: { line, character },
    newName,
  });
  if (!edit) throw new Error(tr("'{0}' cannot be renamed here.", oldName));
  await planAndPreview(
    {
      kind: 'rename',
      title: tr("Rename '{0}' to '{1}'", oldName, newName),
      source: 'clangd',
      params: { oldName, newName },
    },
    edit,
  );
  return preview.plan;
}

/** The files clangd's index lists for the symbol at the position. */
async function referencingFiles(doc: Doc, line: number, character: number): Promise<string[]> {
  const client = lspClient(doc, 'referencesProvider');
  if (!client) return [];
  const refs = (await client
    .request('textDocument/references', {
      textDocument: { uri: lspFileUri(doc.path) },
      position: { line, character },
      context: { includeDeclaration: true },
    })
    .catch(() => null)) as { uri: string }[] | null;
  return [...new Set((refs ?? []).map((r) => pathFromUri(r.uri)))];
}

/** Safe delete through the engine: the plan deletes every declaration of
 * the symbol, or (when anything uses it) is blocked and lists the uses. It
 * is always shown in the preview. */
export async function deleteAt(doc: Doc, line: number, character: number, name: string): Promise<void> {
  const task = startTask({ title: tr("Safe delete '{0}'", name), message: tr('Looking for uses…') });
  try {
    origin = activeDoc()?.path ?? origin;
    const files = await referencingFiles(doc, line, character);
    const plan = await refactorApi.delete(doc.path, { line, character }, files, buffersFor());
    task.finish('done');
    lastRename = null;
    await showPlan(plan, false);
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Safe delete needs the refactoring engine (opcode-refactord).'));
    throw e;
  }
}

/** Extract the selection to a variable (or, with `fn`, the selected
 * statements to a function) through the engine: applied at once when it is
 * safe and changes nothing else, else shown in the preview. */
export async function extractAt(doc: Doc, range: LspRange, name: string, fn = false): Promise<void> {
  const task = startTask({
    title: fn ? tr("Extract function '{0}'", name) : tr("Extract variable '{0}'", name),
    message: tr('Checking…'),
  });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    const extract = fn ? refactorApi.extractFunction : refactorApi.extractVariable;
    plan = await extract(doc.path, range, name, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine')
      throw new Error(
        fn
          ? tr("Extract function needs the refactoring engine; Refactor… offers clangd's Extract to function.")
          : tr("Extract variable needs the refactoring engine; Refactor… offers clangd's Extract to variable."),
      );
    throw e;
  }
  lastRename = null;
  if (plan.confidence === 'safe' && plan.optional.length === 0) await applyPlan(plan);
  else await showPlan(plan, false);
}

/** Inline the local variable or type alias at `position`: every use, or
 * (without `all`, variables) the use there. Applied at once when Safe and nothing else changes;
 * otherwise the preview opens. */
export async function inlineAt(doc: Doc, position: LspPosition, name: string, all = true): Promise<void> {
  const task = startTask({ title: tr("Inline '{0}'", name), message: tr('Checking…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.inline(doc.path, position, all, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine')
      throw new Error(tr("Inline needs the refactoring engine; Refactor… offers clangd's inlining."));
    throw e;
  }
  lastRename = null;
  if (plan.confidence === 'safe' && plan.optional.length === 0) await applyPlan(plan);
  else await showPlan(plan, false);
}

/** Move the function definition at `position` to the matching source or
 * header (ADR-022). Applied at once when Safe; otherwise the preview. */
export async function moveDefinitionAt(doc: Doc, position: LspPosition, to: 'source' | 'header'): Promise<void> {
  const task = startTask({ title: tr('Move definition to {0}', to), message: tr('Checking…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.moveDefinition(doc.path, position, to, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine')
      throw new Error(
        tr("Moving a definition needs the refactoring engine; Refactor… offers clangd's Define Outline."),
      );
    throw e;
  }
  lastRename = null;
  if (plan.confidence === 'safe' && plan.optional.length === 0) await applyPlan(plan);
  else await showPlan(plan, false);
}

/** Move the function or class at `position` to the header `target`
 * (ADR-022): always shown in the preview, since it changes the users too. */
export async function moveToFileAt(doc: Doc, position: LspPosition, target: string): Promise<void> {
  const task = startTask({ title: tr('Move to file'), message: tr('Checking…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.moveToFile(doc.path, position, target, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine')
      throw new Error(tr('Moving a symbol to another file needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Move the function or class declared at `position` (its name: `name`)
 * to `namespace` (ADR-022): always shown in the preview. */
export async function moveToNamespaceAt(
  doc: Doc,
  position: LspPosition,
  name: string,
  namespace: string,
): Promise<void> {
  const task = startTask({ title: tr('Move to namespace'), message: tr('Checking…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.moveToNamespace(doc.path, position, name, namespace, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Moving a symbol to a namespace needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Change the signature of the function at `position` (its name: `name`,
 * ADR-023): describe it, let the user edit it in the dialog, then show the
 * plan in the preview (never applied at once). */
export async function changeSignatureAt(doc: Doc, position: LspPosition, name: string): Promise<void> {
  await signatureAt(doc, position, name, tr('Change signature'), openSignatureDialog);
}

/** Introduce a parameter object for the function at `position` (ADR-023):
 * the chosen parameters become a struct; always shown in the preview. */
export async function introduceParameterObjectAt(doc: Doc, position: LspPosition, name: string): Promise<void> {
  await signatureAt(doc, position, name, tr('Introduce parameter object'), openParameterObjectDialog);
}

/** Make the member function at `position` static or const (ADR-024): the
 * signature stays, the qualifier changes in the whole hierarchy; the
 * recheck proves it. Always shown in the preview. */
export async function qualifyAt(
  doc: Doc,
  position: LspPosition,
  name: string,
  what: 'static' | 'const',
): Promise<void> {
  await signatureAt(doc, position, name, what === 'static' ? tr('Make static') : tr('Make const'), async (d) => {
    if (!d.member && !d.static) throw new Error(tr("'{0}' is not a member function.", d.qualifiedName));
    if (what === 'static' && d.static) throw new Error(tr("'{0}' is static already.", d.qualifiedName));
    if (what === 'const' && d.static) throw new Error(tr("'{0}' is static: it cannot be const.", d.qualifiedName));
    if (what === 'const' && d.const) throw new Error(tr("'{0}' is const already.", d.qualifiedName));
    const spec = specOf(d, { ...draftOf(d), isConst: what === 'const' ? true : d.const });
    return what === 'static' ? { ...spec, const: undefined, static: true } : spec;
  });
}

/** Add `const` to the pointer parameters of the function at `position` that
 * no definition writes through (ADR-025); the recheck proves it. */
export async function constPointersAt(doc: Doc, position: LspPosition, name: string): Promise<void> {
  await signatureAt(doc, position, name, tr('Add const to pointer parameters'), async (d) => {
    const which = d.parameters.flatMap((p, i) => (p.constPointer ? [i] : []));
    if (which.length === 0)
      throw new Error(
        tr(
          "No pointer parameter of '{0}' can be const: each is written through, escapes, or is const already.",
          d.qualifiedName,
        ),
      );
    const spec = specOf(d, draftOf(d));
    return {
      ...spec,
      constPointers: true,
      parameters: spec.parameters.map((p) =>
        p.from !== undefined && d.parameters[p.from]?.constPointer
          ? { ...p, type: d.parameters[p.from]?.constPointer ?? p.type }
          : p,
      ),
    };
  });
}

/** Convert the function at `position` between member and free function
 * (ADR-024): a member takes its object as a first parameter `self`; a
 * free function moves into the class of its first parameter. */
export async function convertAt(doc: Doc, position: LspPosition, name: string, to: 'free' | 'member'): Promise<void> {
  await signatureAt(
    doc,
    position,
    name,
    to === 'free' ? tr('Convert to free function') : tr('Convert to member function'),
    async (d) => {
      if (to === 'free' && !d.member && !d.static)
        throw new Error(tr("'{0}' is not a member function.", d.qualifiedName));
      if (to === 'member' && (d.member || d.static))
        throw new Error(tr("'{0}' is a member function already.", d.qualifiedName));
      return to === 'free' ? { toFree: true } : { toMember: true };
    },
  );
}

/** Encapsulate the data member at `position` (its name: `name`, ADR-024):
 * the dialog names the accessors; always shown in the preview. */
export async function encapsulateFieldAt(doc: Doc, position: LspPosition, name: string): Promise<void> {
  const names = await openFieldDialog(name);
  if (!names) return;
  const task = startTask({ title: tr('Encapsulate field'), message: tr('Finding the uses of {0}…', name) });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.encapsulateField(doc.path, position, name, names, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Encapsulating a field needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Make the definitions of `doc` that no other file uses `static`
 * (ADR-025); always previewed. */
export async function makeFileLocal(doc: Doc): Promise<void> {
  const task = startTask({ title: tr('Make file-local'), message: tr('Searching for uses in other files…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.makeFileLocal(doc.path, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Making definitions file-local needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Move the struct `name` at `position` out of its header (ADR-025), with
 * create and destroy functions if picked; always previewed. */
export async function opaqueStructAt(doc: Doc, position: LspPosition, name: string): Promise<void> {
  const picked = await showQuickPick(
    [
      {
        id: 'plain',
        value: false,
        label: tr('Move the definition'),
        description: tr('The header keeps a declaration'),
      },
      {
        id: 'create',
        value: true,
        label: tr('Move it, and add create and destroy functions'),
        description: tr('calloc and free, declared in the header'),
      },
    ],
    { placeholder: tr('Make {0} an opaque handle', name) },
  );
  if (!picked) return;
  const task = startTask({ title: tr('Opaque handle'), message: tr('Checking the uses of {0}…', name) });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.opaqueStruct(doc.path, position, name, picked.value, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Making a struct opaque needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Convert the macro `name` at `position` (ADR-025) to a constant (the form
 * picked from the language's) or an inline function; always previewed. */
export async function convertMacroAt(
  doc: Doc,
  position: LspPosition,
  name: string,
  to: 'constant' | 'function',
): Promise<void> {
  let form: string | null = null;
  if (to === 'constant') {
    const forms = formsFor(doc.path).filter((f) => f !== 'define');
    const picked = await showQuickPick(
      forms.map((f) => ({ id: f, value: f, label: f })),
      { placeholder: tr('Convert {0} to a constant: the form', name) },
    );
    if (!picked) return;
    form = picked.id;
  }
  const title = to === 'constant' ? tr('Macro to constant') : tr('Macro to function');
  const task = startTask({ title, message: tr('Finding the uses of {0}…', name) });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.convertMacro(doc.path, position, name, to, form, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('{0} needs the refactoring engine.', title));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Replace the literal at `position` (written `literal`) with a named
 * constant (ADR-025); always shown in the preview. */
export async function introduceConstantAt(doc: Doc, position: LspPosition, literal: string): Promise<void> {
  const spec = await openConstantDialog(doc.path, literal);
  if (!spec) return;
  const task = startTask({ title: tr('Replace literal with constant'), message: tr('Finding {0}…', literal) });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.introduceConstant(doc.path, position, spec, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Replacing a literal needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** A class refactoring (ADR-024) of the class at `position` (`name`: the
 * word there, the class's or a member's): the dialog chooses the members;
 * always shown in the preview. */
export async function classRefactoringAt(
  doc: Doc,
  position: LspPosition,
  name: string,
  mode: ClassMode,
): Promise<void> {
  const title = MODE_TITLES[mode];
  const reading = startTask({ title, message: tr('Reading the class at {0}…', name) });
  let description: ClassDescription;
  try {
    description = await refactorApi.describeClass(doc.path, position, name, buffersFor());
    reading.finish('done');
  } catch (e) {
    reading.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('{0} needs the refactoring engine.', title));
    throw e;
  }
  const spec = await openClassDialog(description, mode);
  if (!spec) return;
  const search = [description.name, ...spec.members.map((i) => description.members[i]?.name ?? '')].filter(
    (n, i, all) => n && all.indexOf(n) === i,
  );
  const task = startTask({ title, message: tr('Changing {0}…', description.name) });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.classPlan(doc.path, position, search, spec, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

async function signatureAt(
  doc: Doc,
  position: LspPosition,
  name: string,
  title: string,
  dialog: (d: SignatureDescription) => Promise<SignatureSpec | ParameterObjectSpec | ConvertSpec | undefined>,
): Promise<void> {
  const reading = startTask({ title, message: tr('Reading the signature of {0}…', name) });
  let description: SignatureDescription;
  try {
    description = await refactorApi.describeSignature(doc.path, position, name, buffersFor());
    reading.finish('done');
  } catch (e) {
    reading.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('{0} needs the refactoring engine.', title));
    throw e;
  }
  const spec = await dialog(description);
  if (!spec) return;
  const task = startTask({
    title,
    message: trn(description.calls, 'Changing {0} call…', 'Changing {0} calls…'),
  });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.changeSignature(doc.path, position, name, spec, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Create the matching source or header of `doc` (ADR-022): always shown
 * in the preview, since it creates a file. */
export async function createMatchingFor(doc: Doc): Promise<void> {
  const task = startTask({ title: tr('Create matching file'), message: tr('Checking…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.createMatching(doc.path, buffersFor());
    task.finish('done');
  } catch (e) {
    task.finish('failed', message(e));
    if (message(e) === 'no-engine') throw new Error(tr('Creating the matching file needs the refactoring engine.'));
    throw e;
  }
  lastRename = null;
  await showPlan(plan, false);
}

/** Rename or move a C/C++ file and fix the includes of it (R1). A rename
 * that changes no other file is applied at once; otherwise the preview opens.
 * Resolves false when the engine is not installed: the caller renames the
 * file plainly. */
export async function renameFileTo(from: string, to: string): Promise<boolean> {
  const task = startTask({ title: tr('Rename {0}', basename(from)), message: tr('Finding the includes…') });
  let plan: RefactorPlan;
  try {
    origin = activeDoc()?.path ?? origin;
    plan = await refactorApi.renameFile(from, to, buffersFor());
    task.finish('done');
  } catch (e) {
    if (message(e) === 'no-engine') {
      task.finish('done');
      return false;
    }
    task.finish('failed', message(e));
    throw e;
  }
  const others = plan.files.filter((f) => !f.renamedFrom && f.after !== null);
  if (others.length === 0 && plan.blockers.length === 0 && plan.warnings.length === 0) await applyPlan(plan);
  else await showPlan(plan, true);
  return true;
}

/** Run the last engine rename again with other options (preview toggles). */
export async function rerunRename(options: Partial<RenameOptions>): Promise<void> {
  if (!lastRename || preview.replanning) return;
  const { request, oldName } = lastRename;
  const doc = getDoc(request.file);
  if (!doc) return;
  const shownId = preview.plan?.id;
  const next = { ...optionsOf(request), ...options };
  setPreview({ replanning: true, renameOptions: next });
  try {
    const plan = await renameAt(
      doc,
      request.position.line,
      request.position.character,
      oldName,
      request.newName,
      next,
      false,
    );
    // Show it only if the preview still shows the rename it replaces.
    if (plan && shownId !== undefined && preview.plan?.id === shownId) {
      await showPlan(plan, false);
    } else if (plan) {
      void refactorApi.discard(plan.id).catch(() => {});
    }
  } catch (e) {
    if (preview.plan?.id === shownId) setPreview('error', message(e));
  } finally {
    setPreview('replanning', false);
  }
}

export function canRename(doc: Doc): boolean {
  return !!lspClient(doc, 'renameProvider') || /\.(c|cc|cpp|cxx|h|hh|hpp|hxx|inl)$/i.test(doc.path);
}
