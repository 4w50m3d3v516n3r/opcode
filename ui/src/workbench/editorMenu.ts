/** The editor's context menu: what a right-click (or Shift+F10) offers here. */
import { isStopped } from '../debug/session.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { serversFor } from '../lsp/manager.ts';
import { type CursorContext, refactoringsFor } from '../refactor/available.ts';
import { type CommandItem, type MenuItem, mnemonicOf, plainLabel } from './menus.ts';

const SEP = { kind: 'separator' } as const;

/** Languages with code to stop in. */
const CODE = new Set(['c', 'cpp', 'nasm', 'gas']);

/** Shortcuts that belong to the editor, not to the keymap. */
const EDITOR_KEYS: Record<string, string> = { 'refactor.safeDelete': 'alt+delete' };

/** The refactorings as menu items. An access key is used once: the first
 * item that has it keeps it, or a key press would start the wrong one. */
export function refactorItems(context: CursorContext): MenuItem[] {
  const used = new Set<string>();
  return refactoringsFor(context).flatMap((group, i) => [
    ...(i ? [SEP] : []),
    ...group.map((r): CommandItem => {
      const key = mnemonicOf(r.label);
      const free = !!key && !used.has(key);
      if (key) used.add(key);
      return {
        label: free ? r.label : plainLabel(r.label),
        command: r.command,
        key: EDITOR_KEYS[r.command],
        enabled: r.disabled ? () => false : undefined,
      };
    }),
  ]);
}

const action = (label: string, id: string, key?: string): CommandItem => ({
  label,
  command: 'editor.action',
  args: { id },
  key,
});

/** `item` if a language server of the file can do it. */
function served(capability: string, item: CommandItem): CommandItem[] {
  const language = activeDoc()?.model.getLanguageId();
  return language && serversFor(language).some((s) => s.capabilities[capability]) ? [item] : [];
}

export function editorMenuItems(context: CursorContext, canRename: boolean): MenuItem[] {
  const refactorings = refactorItems(context);
  const language = activeDoc()?.model.getLanguageId() ?? '';
  const groups: MenuItem[][] = [
    [
      ...served('definitionProvider', action('Go to &Definition', 'editor.action.revealDefinition', 'f12')),
      ...served('declarationProvider', action('Go to Dec&laration', 'editor.action.revealDeclaration')),
      ...served('referencesProvider', action('Find All Referen&ces', 'editor.action.goToReferences', 'shift+f12')),
      ...served('definitionProvider', action('Pee&k Definition', 'editor.action.peekDefinition', 'alt+f12')),
    ],
    [
      ...(refactorings.length
        ? ([{ label: '&Quick Fixes and Refactorings…', command: 'refactor.quickActions' }] satisfies MenuItem[])
        : []),
      ...(canRename
        ? ([{ label: 'Re&name Symbol…', command: 'refactor.renameInline', key: 'f2' }] satisfies MenuItem[])
        : []),
      ...(refactorings.length
        ? ([{ kind: 'submenu', label: '&Refactor', items: () => refactorings }] satisfies MenuItem[])
        : []),
      action('Change All &Occurrences', 'editor.action.changeAll', 'ctrl+f2'),
    ],
    [
      ...(CODE.has(language) ? [{ label: 'Toggle &Breakpoint', command: 'debug.toggleBreakpoint' }] : []),
      ...(CODE.has(language) && isStopped()
        ? [
            { label: 'R&un to Cursor', command: 'debug.runToCursor' },
            { label: '&Set Next Statement', command: 'debug.setNextStatement' },
          ]
        : []),
      // A header has no assembly of its own.
      ...(/\.(c|cc|cpp|cxx|c\+\+)$/i.test(context.path)
        ? [{ label: '&View Assembly Output', command: 'build.viewAssembly' }]
        : []),
    ],
    [
      action('Cu&t', 'editor.action.clipboardCutAction', 'ctrl+x'),
      action('Cop&y', 'editor.action.clipboardCopyAction', 'ctrl+c'),
      action('&Paste', 'editor.action.clipboardPasteAction', 'ctrl+v'),
    ],
    [
      ...served('documentFormattingProvider', action('&Format Document', 'editor.action.formatDocument')),
      action('Command P&alette', 'editor.action.quickCommand', 'f1'),
    ],
  ];
  return groups.filter((g) => g.length).flatMap((g, i) => (i ? [SEP, ...g] : g));
}
