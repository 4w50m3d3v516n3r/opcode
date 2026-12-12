import { describe, expect, it } from 'vitest';
import { eventToKey, findConflicts, formatKey, KeybindingResolver, normalizeKey } from './keybindings.ts';

const ev = (code: string, mods: Partial<Record<'ctrl' | 'shift' | 'alt' | 'meta', boolean>> = {}, key = '') => ({
  code,
  key,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: !!mods.meta,
});

describe('normalizeKey', () => {
  it('orders modifiers and lowercases', () => {
    expect(normalizeKey('Shift+Ctrl+P')).toBe('ctrl+shift+p');
    expect(normalizeKey('Control+K  Control+T')).toBe('ctrl+k ctrl+t');
    expect(normalizeKey('alt+ctrl+Esc')).toBe('ctrl+alt+escape');
  });
});

describe('eventToKey', () => {
  it('uses physical key codes', () => {
    expect(eventToKey(ev('KeyP', { ctrl: true, shift: true }, 'P'))).toBe('ctrl+shift+p');
    expect(eventToKey(ev('Comma', { ctrl: true }, ','))).toBe('ctrl+,');
    expect(eventToKey(ev('F1', {}, 'F1'))).toBe('f1');
    expect(eventToKey(ev('Digit0', { ctrl: true }, '0'))).toBe('ctrl+0');
  });

  it('ignores bare modifiers', () => {
    expect(eventToKey(ev('ControlLeft', { ctrl: true }, 'Control'))).toBeNull();
  });

  it('ignores lock keys so they cannot break a chord', () => {
    expect(eventToKey(ev('NumLock', { ctrl: true }, 'NumLock'))).toBeNull();
    expect(eventToKey(ev('CapsLock', {}, 'CapsLock'))).toBeNull();
    expect(eventToKey(ev('', { ctrl: true }, 'NumLock'))).toBeNull();
  });
});

describe('formatKey', () => {
  it('formats for display', () => {
    expect(formatKey('ctrl+shift+p')).toBe('Ctrl+Shift+P');
    expect(formatKey('delete')).toBe('Del');
    expect(formatKey('ctrl+k ctrl+t')).toBe('Ctrl+K Ctrl+T');
  });
});

describe('KeybindingResolver', () => {
  const r = new KeybindingResolver([
    { key: 'ctrl+shift+p', command: 'palette', source: 'default' },
    { key: 'ctrl+k ctrl+t', command: 'theme', source: 'default' },
    { key: 'ctrl+b', command: 'sidebar', source: 'default' },
    { key: 'ctrl+b', command: 'plugin.override', source: 'plugin:x' },
  ]);

  it('matches single keys, later sources win', () => {
    expect(r.press('ctrl+shift+p')).toMatchObject({ kind: 'match', binding: { command: 'palette' } });
    expect(r.press('ctrl+b')).toMatchObject({ kind: 'match', binding: { command: 'plugin.override' } });
  });

  it('handles chords', () => {
    expect(r.press('ctrl+k')).toEqual({ kind: 'pending', prefix: 'ctrl+k' });
    expect(r.press('ctrl+t')).toMatchObject({ kind: 'match', binding: { command: 'theme' } });
    expect(r.press('ctrl+k')).toEqual({ kind: 'pending', prefix: 'ctrl+k' });
    expect(r.press('x')).toEqual({ kind: 'none' });
  });

  it('reports conflicts', () => {
    const c = findConflicts(r.all().concat([{ key: 'Ctrl+B', command: 'sidebar', source: 'default' }]));
    expect(c).toHaveLength(1);
  });
});
