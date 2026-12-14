/** Theme commands: edit (live), import VS Code / TextMate themes. */

import type { ThemeFile } from '@opcode/api/theme-tokens';
import type { UiCommand } from '../core/commands.ts';
import { ipc, pluginUrl } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { currentThemeFile } from '../core/theme.ts';
import { tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { fromTmTheme, fromVsCode } from './convert.ts';

async function bundled(id: 'opcode-dark' | 'opcode-light'): Promise<ThemeFile> {
  const res = await fetch(pluginUrl('themes-core', `themes/${id}.json`));
  return (await res.json()) as ThemeFile;
}

/** Convert a VS Code `.json` or TextMate `.tmTheme` file. */
export async function importThemeFile(path: string): Promise<ThemeFile> {
  const { text } = await ipc.fsRead(path);
  const [dark, light] = await Promise.all([bundled('opcode-dark'), bundled('opcode-light')]);
  if (/\.(tmTheme|xml|plist)$/i.test(path) || text.trimStart().startsWith('<'))
    return fromTmTheme(text, { dark, light });
  const kind = /"type"\s*:\s*"light"/.test(text) ? light : dark;
  return fromVsCode(text, kind);
}

export const themeCommands: UiCommand[] = [
  {
    id: 'keybindings.open',
    title: 'Keyboard Shortcuts',
    category: 'Preferences',
    handler: () => layoutActions.reveal('keybindings'),
  },
  {
    id: 'theme.edit',
    title: 'Edit Theme (live)',
    category: 'Preferences',
    handler: async () => {
      const { editTheme } = await import('./ThemeEditor.tsx');
      const cur = currentThemeFile();
      if (cur) editTheme({ ...cur, name: `${cur.name} (edited)` });
      layoutActions.reveal('theme-editor');
    },
  },
  {
    id: 'theme.import',
    title: 'Import Theme (VS Code JSON or TextMate .tmTheme)…',
    category: 'Preferences',
    description: 'Args: { "path": "<file>" }',
    handler: async (args) => {
      let path = (args as { path?: string } | null)?.path;
      if (!path) {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const picked = await open({
          multiple: false,
          filters: [{ name: tr('Themes'), extensions: ['json', 'jsonc', 'tmTheme', 'xml'] }],
        });
        if (typeof picked !== 'string') return null;
        path = picked;
      }
      try {
        const theme = await importThemeFile(path);
        const { editTheme } = await import('./ThemeEditor.tsx');
        editTheme(theme);
        layoutActions.reveal('theme-editor');
        notify({
          message: tr('Imported "{0}"', theme.name),
          detail: tr('Adjust it in the Theme Editor, then export it as a theme plugin.'),
          severity: 'info',
        });
        return theme.name;
      } catch (e) {
        notify({ message: tr('Could not import the theme'), detail: String(e), severity: 'error' });
        return null;
      }
    },
  },
];
