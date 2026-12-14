/** File, editor, terminal and language-server commands (M1). */

import type { UiCommand } from '../core/commands.ts';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { getDoc, isDirty, saveAll, saveDocument } from '../editor/documents.ts';
import { activeDoc, editorIfCreated } from '../editor/editorHost.ts';
import { loadMonaco } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { restartServers } from '../lsp/manager.ts';
import { renameFileTo } from '../refactor/refactor.ts';
import {
  basename,
  dirname,
  EDITOR_PREFIX,
  joinPath,
  openFile,
  pickAndOpenFile,
  pickAndOpenFolder,
  relativePath,
  revealInExplorer,
  workspace,
} from '../workspace/workspace.ts';
import { layoutActions } from './layoutStore.ts';
import { showInputBox, showQuickPick } from './palette.ts';

/** C and C++ files: renaming them fixes their includes. */
const CXX_FILE = /\.(c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx|h\+\+|inl|ipp|tpp)$/i;

function argString(args: unknown, key: string): string | undefined {
  if (args && typeof args === 'object' && key in args) {
    const v = (args as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: Windows forbids control characters in file names
const INVALID_NAME = /[<>:"|?*\u0000-\u001f]/;

function validateName(v: string): string | null {
  if (!v.trim()) return tr('Enter a name');
  if (INVALID_NAME.test(v.replace(/^[A-Za-z]:/, ''))) return tr('Names cannot contain < > : " | ? *');
  if (v.split(/[\\/]/).some((p) => p === '..')) return tr('Use a path inside the folder');
  return null;
}

function targetDir(): string | undefined {
  const d = activeDoc();
  return d ? dirname(d.path) : workspace()?.root;
}

let fileCache: { root: string; files: string[]; at: number } | undefined;

async function quickOpen(): Promise<void> {
  const root = workspace()?.root;
  if (!root) {
    await pickAndOpenFile();
    return;
  }
  if (!fileCache || fileCache.root !== root || Date.now() - fileCache.at > 10_000) {
    fileCache = { root, files: await ipc.fsWalk(), at: Date.now() };
  }
  const items = fileCache.files.map((rel) => {
    const slash = rel.lastIndexOf('/');
    return {
      id: rel,
      label: rel.slice(slash + 1),
      description: slash > 0 ? rel.slice(0, slash) : undefined,
      value: rel,
    };
  });
  const picked = await showQuickPick(items, { placeholder: tr('Go to file (fuzzy, e.g. "srcmain")') });
  if (picked) await openFile(joinPath(root, picked.value.replace(/\//g, '\\')));
}

export const editorCommands: UiCommand[] = [
  { id: 'file.openFolder', title: 'Open Folder…', category: 'File', handler: pickAndOpenFolder },
  { id: 'file.openFile', title: 'Open File…', category: 'File', handler: pickAndOpenFile },
  {
    id: 'file.open',
    title: 'Open Path',
    category: 'File',
    description: 'Args: { "path": "<file>", "line"?: n, "column"?: n }',
    handler: async (args) => {
      const path = argString(args, 'path');
      if (!path) throw new Error('missing "path"');
      const { line, column } = args as { line?: number; column?: number };
      await openFile(path, line ? { line, column } : undefined);
    },
  },
  { id: 'workbench.quickOpen', title: 'Go to File…', category: 'File', handler: quickOpen },
  {
    id: 'file.save',
    title: 'Save',
    category: 'File',
    handler: async () => {
      const d = activeDoc();
      if (d) await saveDocument(d.path);
    },
  },
  { id: 'file.saveAll', title: 'Save All', category: 'File', handler: saveAll },
  {
    id: 'file.newFile',
    title: 'New File…',
    category: 'File',
    description: 'Args: { "dir": "<folder>" } (default: the folder of the active file)',
    handler: async (args) => {
      const dir = argString(args, 'dir') ?? targetDir();
      if (!dir) return notify({ message: tr('Open a folder first'), severity: 'info' });
      const name = await showInputBox({
        prompt: tr('New file in {0}', relativePath(dir) || basename(dir)),
        validate: validateName,
      });
      if (!name) return;
      const path = joinPath(dir, name.replace(/\//g, '\\'));
      await ipc.fsCreate(path, false);
      revealInExplorer(path);
      await openFile(path);
    },
  },
  {
    id: 'file.newFolder',
    title: 'New Folder…',
    category: 'File',
    description: 'Args: { "dir": "<folder>" } (default: the folder of the active file)',
    handler: async (args) => {
      const dir = argString(args, 'dir') ?? targetDir();
      if (!dir) return notify({ message: tr('Open a folder first'), severity: 'info' });
      const name = await showInputBox({
        prompt: tr('New folder in {0}', relativePath(dir) || basename(dir)),
        validate: validateName,
      });
      if (!name) return;
      const path = joinPath(dir, name.replace(/\//g, '\\'));
      await ipc.fsCreate(path, true);
      revealInExplorer(path);
    },
  },
  {
    id: 'file.copyPath',
    title: 'Copy Full Path',
    category: 'File',
    description: 'Args: { "path": "<file or folder>" } (default: active file)',
    handler: async (args) => {
      const path = argString(args, 'path') ?? activeDoc()?.path;
      if (path) await navigator.clipboard.writeText(path);
    },
  },
  {
    id: 'file.copyRelativePath',
    title: 'Copy Relative Path',
    category: 'File',
    description: 'Relative to the open folder. Args: { "path": "<file or folder>" } (default: active file)',
    handler: async (args) => {
      const path = argString(args, 'path') ?? activeDoc()?.path;
      if (path) await navigator.clipboard.writeText(relativePath(path));
    },
  },
  {
    id: 'file.reveal',
    title: 'Open in File Explorer',
    category: 'File',
    description: 'Args: { "path": "<file or folder>" } (default: active file)',
    handler: async (args) => {
      const path = argString(args, 'path') ?? activeDoc()?.path;
      if (path) await ipc.fsReveal(path);
    },
  },
  {
    id: 'file.rename',
    title: 'Rename…',
    category: 'File',
    description: 'Args: { "path": "<file>" } (default: active file)',
    handler: async (args) => {
      const path = argString(args, 'path') ?? activeDoc()?.path;
      if (!path) return;
      if (getDoc(path) && isDirty(path))
        return notify({ message: tr('Save the file before renaming it'), severity: 'warning' });
      const name = await showInputBox({
        prompt: tr('Rename {0}', basename(path)),
        value: basename(path),
        validate: validateName,
      });
      if (!name || name === basename(path)) return;
      const to = joinPath(dirname(path), name);
      // C and C++ files: through the refactoring, which fixes the includes.
      let plain = false;
      if (CXX_FILE.test(path) && workspace()?.root) {
        try {
          if (await renameFileTo(path, to)) return;
          plain = true;
        } catch (e) {
          return notify({
            message: tr('Could not rename {0}', basename(path)),
            detail: e instanceof Error ? e.message : String(e),
            severity: 'warning',
          });
        }
      }
      const wasOpen = !!getDoc(path);
      if (wasOpen) await layoutActions.requestClose(EDITOR_PREFIX + path);
      await ipc.fsRename(path, to);
      if (wasOpen) await openFile(to);
      if (plain)
        notify({
          message: tr('Renamed {0}; includes of it were not updated', basename(path)),
          detail: tr('The refactoring engine is not installed.'),
          severity: 'info',
        });
    },
  },
  {
    id: 'file.delete',
    title: 'Delete (to Recycle Bin)',
    category: 'File',
    description: 'Args: { "path": "<file or folder>" } (default: active file)',
    handler: async (args) => {
      const path = argString(args, 'path') ?? activeDoc()?.path;
      if (!path) return;
      const ok = await showQuickPick(
        [
          { id: 'yes', label: tr('Move {0} to the Recycle Bin', basename(path)), value: true },
          { id: 'no', label: tr('Cancel'), value: false },
        ],
        { placeholder: tr('Delete {0}?', relativePath(path)) },
      );
      if (!ok?.value) return;
      if (getDoc(path)) {
        layoutActions.close(EDITOR_PREFIX + path);
      }
      await ipc.fsDelete(path);
    },
  },
  {
    id: 'editor.action',
    title: 'Run Editor Action',
    category: 'Editor',
    description: 'Runs a built-in editor action. Args: { "id": "editor.action.formatDocument" }',
    handler: async (args) => {
      const id = argString(args, 'id');
      const ed = editorIfCreated();
      if (!id || !ed) return;
      ed.focus();
      const action = ed.getAction(id);
      // Undo, redo and a few others are editor commands, not actions.
      if (action) await action.run();
      else ed.trigger('opcode', id, null);
    },
  },
  {
    id: 'editor.changeLanguage',
    title: 'Change Language Mode',
    category: 'Editor',
    handler: async () => {
      const d = activeDoc();
      if (!d) return;
      const m = await loadMonaco();
      const langs = m.languages.getLanguages();
      const picked = await showQuickPick(
        langs.map((l) => ({ id: l.id, label: l.aliases?.[0] ?? l.id, description: l.id, value: l.id })),
        { placeholder: tr('Select language mode'), activeId: d.model.getLanguageId() },
      );
      if (picked) m.editor.setModelLanguage(d.model, picked.value);
    },
  },
  {
    id: 'terminal.clear',
    title: 'Clear Terminal',
    category: 'Terminal',
    handler: async () => (await import('../terminal/terminals.ts')).clearTerminal(),
  },
  {
    id: 'terminal.new',
    title: 'New Terminal',
    category: 'Terminal',
    description: 'Args: { "cwd": "<folder>" } (default: the open folder)',
    handler: async (args) => {
      // xterm.js loads on first use, not at startup.
      const { createTerminal } = await import('../terminal/terminals.ts');
      await createTerminal({ cwd: argString(args, 'cwd') });
      layoutActions.reveal('terminal');
    },
  },
  {
    id: 'terminal.newMsys2',
    title: 'Open MSYS2 Shell',
    category: 'Terminal',
    description: 'A login shell in the validated MSYS2 environment (only its tools on PATH).',
    handler: async () => {
      const { createTerminal } = await import('../terminal/terminals.ts');
      await createTerminal({ msys2: true });
      layoutActions.reveal('terminal');
    },
  },
  {
    id: 'toolchains.setup',
    title: 'Toolchain Setup',
    category: 'Tools',
    handler: () => layoutActions.reveal('toolchain-setup'),
  },
  {
    id: 'terminal.toggle',
    title: 'Toggle Terminal',
    category: 'Terminal',
    handler: () => layoutActions.toggleWindow('terminal'),
  },
  {
    id: 'workbench.showExplorer',
    title: 'Show Explorer',
    category: 'View',
    handler: () => layoutActions.reveal('explorer'),
  },
  {
    id: 'workbench.showSearch',
    title: 'Search in Files',
    category: 'View',
    handler: () => layoutActions.reveal('search'),
  },
  {
    id: 'workbench.showProblems',
    title: 'Show Problems',
    category: 'View',
    handler: () => layoutActions.reveal('problems'),
  },
  {
    id: 'languageServers.restart',
    title: 'Restart Language Servers',
    category: 'Language Servers',
    handler: restartServers,
  },
];
