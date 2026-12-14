/** The Explorer's context menu. */

import type { FsEntry } from '../core/ipc.ts';
import { tr } from '../i18n/i18n.ts';
import type { CommandItem, MenuItem } from '../workbench/menus.ts';
import { dirname } from './workspace.ts';

const SEP = { kind: 'separator' } as const;

/** For `entry`, or (a click below the files) for the open folder `root`. */
export function explorerMenuItems(root: string, entry?: FsEntry): MenuItem[] {
  const path = entry?.path ?? root;
  // New files go into the folder, or next to the file.
  const dir = entry?.kind === 'file' ? dirname(entry.path) : path;
  const cmd = (label: string, command: string, args: unknown, key?: string): CommandItem => ({
    label,
    command,
    args,
    key,
  });
  return [
    ...(entry?.kind === 'file' ? [cmd('&Open', 'file.open', { path }, 'enter'), SEP] : []),
    cmd(tr('New &File…'), 'file.newFile', { dir }),
    cmd(tr('New Fol&der…'), 'file.newFolder', { dir }),
    SEP,
    ...(entry
      ? [cmd(tr('&Rename…'), 'file.rename', { path }, 'f2'), cmd('De&lete', 'file.delete', { path }, 'delete'), SEP]
      : []),
    cmd(tr('&Copy Full Path'), 'file.copyPath', { path }),
    ...(entry ? [cmd(tr('Copy Relative &Path'), 'file.copyRelativePath', { path })] : []),
    SEP,
    cmd(tr('Open in File E&xplorer'), 'file.reveal', { path }),
    cmd(tr('Open in &Terminal'), 'terminal.new', { cwd: dir }),
  ];
}
