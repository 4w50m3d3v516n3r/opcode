import { describe, expect, it } from 'vitest';
import type { Keybinding } from './keybindings.ts';
import { compose, conflictsFor, KEYMAPS } from './keymaps.ts';

const D: Keybinding[] = [
  { key: 'ctrl+p', command: 'workbench.quickOpen', source: 'default' },
  { key: 'f7', command: 'build.build', source: 'default' },
  { key: 'ctrl+shift+b', command: 'build.build', source: 'default' },
  { key: 'ctrl+k ctrl+c', command: 'editor.comment', source: 'default' },
];
const P: Keybinding[] = [{ key: 'ctrl+alt+h', command: 'hello.say', source: 'plugin:hello' }];
const keysOf = (all: Keybinding[], cmd: string) => all.filter((b) => b.command === cmd).map((b) => b.key);

describe('keymaps', () => {
  it('default keeps defaults and plugins', () => {
    const all = compose(D, P, 'default', []);
    expect(keysOf(all, 'build.build')).toEqual(['f7', 'ctrl+shift+b']);
    expect(keysOf(all, 'hello.say')).toEqual(['ctrl+alt+h']);
  });

  it('VS Code preset drops Visual Studio build keys', () => {
    const all = compose(D, P, 'vscode', []);
    expect(keysOf(all, 'build.build')).toEqual(['ctrl+shift+b']);
  });

  it('Visual Studio preset adds its keys and frees Ctrl+P', () => {
    const all = compose(D, P, 'visual-studio', []);
    expect(keysOf(all, 'workbench.quickOpen')).toEqual(['ctrl+t', 'ctrl+,']);
    expect(keysOf(all, 'workbench.closeActiveEditor')).toEqual(['ctrl+f4']);
  });

  it('user bindings add, unbind a command, or unbind one key', () => {
    const all = compose(D, P, 'default', [
      { key: 'ctrl+alt+b', command: 'build.build' },
      { key: 'f7', command: '-build.build' },
      { key: '', command: 'hello.say' },
    ]);
    expect(keysOf(all, 'build.build')).toEqual(['ctrl+shift+b', 'ctrl+alt+b']);
    expect(keysOf(all, 'hello.say')).toEqual([]);
    expect(all.at(-1)?.source).toBe('user');
  });

  it('finds conflicts, including chord prefixes', () => {
    const all = compose(D, P, 'default', []);
    expect(conflictsFor(all, 'f7', 'debug.start').map((b) => b.command)).toEqual(['build.build']);
    expect(conflictsFor(all, 'f7', 'build.build')).toEqual([]);
    // Ctrl+K alone would swallow the Ctrl+K Ctrl+C chord.
    expect(conflictsFor(all, 'ctrl+k', 'x').map((b) => b.command)).toEqual(['editor.comment']);
    expect(conflictsFor(all, 'ctrl+p ctrl+x', 'x').map((b) => b.command)).toEqual(['workbench.quickOpen']);
  });

  it('every preset is labelled', () => {
    for (const k of Object.values(KEYMAPS)) expect(k.label).toBeTruthy();
  });
});
