/** Open folder, file opening into editor tabs, and file operations. */

import { createSignal } from 'solid-js';
import { ipc, type WorkspaceInfo } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { closeDocument, getDoc, isDirty, onFilesChanged, openDocument, saveDocument } from '../editor/documents.ts';
import { EditorView } from '../editor/EditorView.tsx';
import { forgetViewState, revealWhenShown } from '../editor/editorHost.ts';
import { tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { showQuickPick } from '../workbench/palette.ts';
import { registerPanelFactory } from '../workbench/panels.ts';

const [workspace, setWorkspace] = createSignal<WorkspaceInfo | null>(null);

export { workspace };

type FsListener = (paths: string[]) => void;
const fsListeners = new Set<FsListener>();
export function onFsChanged(l: FsListener): () => void {
  fsListeners.add(l);
  return () => fsListeners.delete(l);
}

/** A file or folder the Explorer is to show and select. */
const [revealed, setRevealed] = createSignal<string | null>(null, { equals: false });

export { revealed, setRevealed as revealInExplorer };

export const EDITOR_PREFIX = 'editor:';

export function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

export function dirname(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return i > 0 ? path.slice(0, i) : path;
}

export function joinPath(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, '')}\\${name}`;
}

export function relativePath(path: string): string {
  const root = workspace()?.root;
  if (root && path.toLowerCase().startsWith(root.toLowerCase())) return path.slice(root.length).replace(/^[\\/]/, '');
  return path;
}

async function confirmClose(path: string): Promise<boolean> {
  if (!isDirty(path)) return true;
  const choice = await showQuickPick(
    [
      { id: 'save', label: tr('Save'), value: 'save' },
      { id: 'discard', label: tr("Don't Save"), value: 'discard' },
      { id: 'cancel', label: tr('Cancel'), value: 'cancel' },
    ],
    { placeholder: tr('{0} has unsaved changes', basename(path)) },
  );
  if (!choice || choice.value === 'cancel') return false;
  if (choice.value === 'save') return saveDocument(path);
  return true;
}

registerPanelFactory(EDITOR_PREFIX, (id) => {
  const path = id.slice(EDITOR_PREFIX.length);
  return {
    id,
    title: basename(path),
    tooltip: path,
    icon: 'files',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    dirty: () => isDirty(path),
    onBeforeClose: () => confirmClose(path),
    onClosed: () => {
      forgetViewState(path);
      closeDocument(path);
    },
    component: () => EditorView({ path }),
  };
});

/** Open a file in an editor tab, optionally selecting a range. */
/** Open a file in an editor (at a line). False when it cannot be opened;
 *  `quiet` skips the error notification (the caller handles it). */
export async function openFile(
  path: string,
  at?: { line: number; column?: number; endColumn?: number },
  opts: { quiet?: boolean } = {},
): Promise<boolean> {
  // A file reached through a link (F:\src -> E:\src) opens under its real
  // path, the one the debugger reports, so a stop and a breakpoint land in
  // the same tab. A tab already open under the given path stays.
  if (!getDoc(path)) path = await ipc.fsResolve(path).catch(() => path);
  try {
    await openDocument(path);
  } catch (e) {
    if (!opts.quiet) notify({ message: tr('Cannot open {0}', basename(path)), detail: String(e), severity: 'error' });
    return false;
  }
  if (at) revealWhenShown(path, at.line, at.column, at.endColumn);
  layoutActions.reveal(EDITOR_PREFIX + path);
  return true;
}

export async function openFolder(path: string): Promise<void> {
  try {
    setWorkspace(await ipc.workspaceOpen(path));
    layoutActions.reveal('explorer');
  } catch (e) {
    notify({ message: tr('Cannot open folder'), detail: String(e), severity: 'error' });
  }
}

export async function initWorkspace(initial: WorkspaceInfo | null): Promise<void> {
  setWorkspace(initial);
  await ipc.onWorkspaceChanged((w) => setWorkspace(w));
  await ipc.onFsChanged((paths) => {
    void onFilesChanged(paths);
    for (const l of fsListeners) l(paths);
  });
  if (initial) log.info(`workspace: ${initial.root}`);
}

export async function pickAndOpenFolder(): Promise<void> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false, defaultPath: workspace()?.root });
  if (typeof picked === 'string') await openFolder(picked);
}

export async function pickAndOpenFile(): Promise<void> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({
    multiple: false,
    defaultPath: workspace()?.root,
    filters: [
      {
        name: tr('Source'),
        extensions: ['c', 'h', 'cpp', 'cc', 'cxx', 'hpp', 'hh', 'asm', 'inc', 's', 'S', 'txt', 'md', 'json', 'cmake'],
      },
      { name: tr('All files'), extensions: ['*'] },
    ],
  });
  if (typeof picked === 'string') await openFile(picked);
}
