/**
 * Open documents: one Monaco model per file, encoding preserved on save,
 * dirty tracking via the model's alternative version id (undo back to the
 * saved state makes it clean again), and reload on external changes.
 */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createStore } from 'solid-js/store';
import { ipc } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { tr } from '../i18n/i18n.ts';
import { languageForPath, loadMonaco } from './monaco.ts';

export type Encoding = 'utf8' | 'utf8-bom' | 'utf16le' | 'utf16be' | 'windows1252';

export interface Doc {
  path: string;
  uri: string;
  model: Monaco.editor.ITextModel;
  encoding: Encoding;
  savedVersion: number;
  /** Open time measurement for the 100k-line budget. */
  openMs: number;
}

type DocListener = (doc: Doc) => void;

const docs = new Map<string, Doc>();
const opening = new Map<string, Promise<Doc>>();
const [state, setState] = createStore<{ dirty: Record<string, boolean>; deleted: Record<string, boolean> }>({
  dirty: {},
  deleted: {},
});
const openListeners = new Set<DocListener>();
const closeListeners = new Set<DocListener>();
const saveListeners = new Set<DocListener>();

export const docState = state;

export function keyOf(path: string): string {
  return path.replace(/\//g, '\\').toLowerCase();
}

export function getDoc(path: string): Doc | undefined {
  return docs.get(keyOf(path));
}

export function allDocs(): Doc[] {
  return [...docs.values()];
}

export function docForModel(model: Monaco.editor.ITextModel): Doc | undefined {
  for (const d of docs.values()) if (d.model === model) return d;
  return undefined;
}

export function onDocOpened(l: DocListener): () => void {
  openListeners.add(l);
  return () => openListeners.delete(l);
}
export function onDocClosed(l: DocListener): () => void {
  closeListeners.add(l);
  return () => closeListeners.delete(l);
}
export function onDocSaved(l: DocListener): () => void {
  saveListeners.add(l);
  return () => saveListeners.delete(l);
}

function updateDirty(doc: Doc): void {
  const dirty = doc.model.getAlternativeVersionId() !== doc.savedVersion;
  const k = keyOf(doc.path);
  if (!!state.dirty[k] !== dirty) setState('dirty', k, dirty);
}

/** After a transient edit was reverted (the inline rename's live preview):
 * the document is clean again if it was clean before. */
export function keepClean(doc: Doc, wasClean: boolean): void {
  if (wasClean) doc.savedVersion = doc.model.getAlternativeVersionId();
  updateDirty(doc);
}

export function isDirty(path: string): boolean {
  return !!state.dirty[keyOf(path)];
}

export async function openDocument(path: string): Promise<Doc> {
  const k = keyOf(path);
  const existing = docs.get(k);
  if (existing) return existing;
  const inflight = opening.get(k);
  if (inflight) return inflight;
  const p = (async () => {
    const t0 = performance.now();
    const [m, file] = await Promise.all([
      loadMonaco(),
      ipc.fsRead(path) as Promise<{ text: string; encoding: Encoding }>,
    ]);
    const uri = m.Uri.file(path);
    const model = m.editor.getModel(uri) ?? m.editor.createModel(file.text, languageForPath(path), uri);
    const doc: Doc = {
      path,
      uri: uri.toString(),
      model,
      encoding: file.encoding,
      savedVersion: model.getAlternativeVersionId(),
      openMs: performance.now() - t0,
    };
    model.onDidChangeContent(() => updateDirty(doc));
    docs.set(k, doc);
    for (const l of openListeners) l(doc);
    return doc;
  })();
  opening.set(k, p);
  try {
    return await p;
  } finally {
    opening.delete(k);
  }
}

export async function saveDocument(path: string): Promise<boolean> {
  const doc = getDoc(path);
  if (!doc) return false;
  try {
    await ipc.fsWrite(doc.path, doc.model.getValue(), doc.encoding);
  } catch (e) {
    notify({ message: tr('Could not save {0}', doc.path), detail: String(e), severity: 'error' });
    return false;
  }
  doc.savedVersion = doc.model.getAlternativeVersionId();
  setState('deleted', keyOf(path), false);
  updateDirty(doc);
  for (const l of saveListeners) l(doc);
  return true;
}

export async function saveAll(): Promise<void> {
  for (const d of docs.values()) if (isDirty(d.path)) await saveDocument(d.path);
}

export function closeDocument(path: string): void {
  const k = keyOf(path);
  const doc = docs.get(k);
  if (!doc) return;
  docs.delete(k);
  setState('dirty', k, false);
  for (const l of closeListeners) l(doc);
  doc.model.dispose();
}

/** React to file-watcher events: reload clean documents, flag deleted ones. */
export async function onFilesChanged(paths: string[]): Promise<void> {
  for (const p of paths) {
    const doc = getDoc(p);
    if (!doc) continue;
    let file: { text: string; encoding: Encoding };
    try {
      file = (await ipc.fsRead(doc.path)) as { text: string; encoding: Encoding };
    } catch {
      setState('deleted', keyOf(p), true);
      continue;
    }
    setState('deleted', keyOf(p), false);
    const current = doc.model.getValue();
    if (file.text === current) continue;
    if (isDirty(doc.path)) {
      log.warn(`${doc.path} changed on disk while it has unsaved edits; keeping your version`);
      continue;
    }
    // One undoable edit, so the user can step back to their previous view.
    doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: file.text }], () => null);
    doc.encoding = file.encoding;
    doc.savedVersion = doc.model.getAlternativeVersionId();
    updateDirty(doc);
  }
}
