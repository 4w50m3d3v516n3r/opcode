/**
 * Keymap presets (spec section 13) and composing the effective bindings:
 * defaults → plugins → preset → user. Later layers win for the same key.
 */
import { type Keybinding, normalizeKey } from './keybindings.ts';

export type KeymapId = 'default' | 'visual-studio' | 'vscode';

export interface KeymapPreset {
  label: string;
  /** Keys whose earlier bindings are removed. */
  unbind: string[];
  bind: Omit<Keybinding, 'source'>[];
}

/** Differences from Opcode's defaults (which mix VS Code navigation with Visual Studio build keys). */
export const KEYMAPS: Record<KeymapId, KeymapPreset> = {
  default: { label: 'Opcode (default)', unbind: [], bind: [] },
  'visual-studio': {
    label: 'Visual Studio',
    unbind: ['ctrl+w', 'ctrl+p'],
    bind: [
      { key: 'ctrl+q', command: 'workbench.showCommands' },
      { key: 'ctrl+t', command: 'workbench.quickOpen' },
      { key: 'ctrl+,', command: 'workbench.quickOpen' },
      { key: 'ctrl+f4', command: 'workbench.closeActiveEditor' },
      { key: 'ctrl+alt+l', command: 'workbench.showExplorer' },
      { key: 'ctrl+alt+o', command: 'workbench.showOutput' },
      { key: 'ctrl+\\ ctrl+e', command: 'workbench.showProblems' },
      { key: 'ctrl+k ctrl+d', command: 'editor.action', args: { id: 'editor.action.formatDocument' } },
      { key: 'ctrl+alt+break', command: 'debug.pause' },
      { key: 'ctrl+shift+b', command: 'build.build' },
      { key: 'ctrl+alt+f7', command: 'build.rebuild' },
      { key: 'ctrl+f7', command: 'build.buildFile' },
      { key: 'ctrl+alt+d', command: 'debug.showDisassembly' },
      { key: 'ctrl+alt+g', command: 'debug.showRegisters' },
      { key: 'ctrl+alt+m 1', command: 'debug.showMemory' },
      { key: 'ctrl+alt+c', command: 'workbench.revealPanel', args: { panel: 'debug' } },
      { key: 'ctrl+shift+a', command: 'file.newFile' },
    ],
  },
  vscode: {
    label: 'VS Code',
    unbind: ['f7', 'ctrl+f7', 'ctrl+alt+f7', 'ctrl+break', 'ctrl+shift+f10', 'ctrl+alt+i'],
    bind: [
      { key: 'ctrl+k ctrl+s', command: 'keybindings.open' },
      { key: 'ctrl+shift+d', command: 'workbench.revealPanel', args: { panel: 'debug' } },
      { key: 'ctrl+g', command: 'editor.action', args: { id: 'editor.action.gotoLine' } },
    ],
  },
};

/** A user binding: `{ key, command }` adds; `{ key: '', command }` unbinds the
 *  command everywhere; `{ key, command: '-x' }` unbinds that key from x. */
export interface UserBinding {
  key: string;
  command: string;
  args?: unknown;
}

export function compose(
  defaults: readonly Keybinding[],
  plugins: readonly Keybinding[],
  keymap: KeymapId,
  user: readonly UserBinding[],
): Keybinding[] {
  const preset = KEYMAPS[keymap] ?? KEYMAPS.default;
  const gone = new Set(preset.unbind.map(normalizeKey));
  let all: Keybinding[] = [...defaults, ...plugins].filter((b) => !gone.has(normalizeKey(b.key)));
  all.push(...preset.bind.map((b) => ({ ...b, source: `keymap:${keymap}` })));
  for (const u of user) {
    if (!u.command) continue;
    if (u.command.startsWith('-')) {
      const cmd = u.command.slice(1);
      const k = normalizeKey(u.key);
      all = all.filter((b) => !(b.command === cmd && normalizeKey(b.key) === k));
    } else if (!u.key.trim()) {
      all = all.filter((b) => b.command !== u.command);
    } else {
      all.push({ key: u.key, command: u.command, args: u.args, source: 'user' });
    }
  }
  return all;
}

/**
 * Bindings that `key` would take over: other commands already bound to it.
 * (Chords: a single key that is the prefix of a chord also conflicts.)
 */
export function conflictsFor(all: readonly Keybinding[], key: string, command: string): Keybinding[] {
  const k = normalizeKey(key);
  const first = k.split(' ')[0];
  return all.filter((b) => {
    if (b.command === command) return false;
    const bk = normalizeKey(b.key);
    return bk === k || bk.split(' ')[0] === k || (k.includes(' ') && bk === first);
  });
}
