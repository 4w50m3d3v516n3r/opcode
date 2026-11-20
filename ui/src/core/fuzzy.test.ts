import { describe, expect, it } from 'vitest';
import { fuzzyFilter, fuzzyMatch } from './fuzzy.ts';

describe('fuzzyMatch', () => {
  it('matches characters in order, case-insensitively', () => {
    expect(fuzzyMatch('tsb', 'Toggle Side Bar')?.positions).toEqual([0, 7, 12]);
    expect(fuzzyMatch('xyz', 'Toggle Side Bar')).toBeNull();
    expect(fuzzyMatch('bar side', 'Toggle Side Bar')).toBeNull();
  });

  it('empty query matches everything with score 0', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('prefers word starts over scattered letters', () => {
    const wordStarts = fuzzyMatch('sh', 'Hello: Say Hello')!;
    expect(wordStarts.positions).toEqual([7, 11]);
  });

  it('ranks acronym and prefix matches above weak matches', () => {
    const items = ['Preferences: Open Settings Folder', 'View: Toggle Panel', 'Plugins: Rescan Plugins'];
    const ranked = fuzzyFilter(items, 'tp', (s) => s).map((r) => r.item);
    expect(ranked[0]).toBe('View: Toggle Panel');
  });

  it('keeps original order for empty query', () => {
    const items = ['b', 'a', 'c'];
    expect(fuzzyFilter(items, '', (s) => s).map((r) => r.item)).toEqual(items);
  });
});
