import { describe, expect, it } from 'vitest';
import { type CursorContext, isName, parseHover, refactoringsFor, type SymbolInfo } from './available.ts';

const symbol = (kind: string, more: Partial<SymbolInfo> = {}): SymbolInfo => ({
  kind,
  local: false,
  parameters: false,
  pointers: false,
  functionLike: false,
  struct: false,
  ...more,
});
const at = (more: Partial<CursorContext>): CursorContext => ({
  path: 'C:\\p\\src\\a.cpp',
  selection: false,
  literal: false,
  ...more,
});
const ids = (c: CursorContext) =>
  refactoringsFor(c)
    .flat()
    .filter((r) => !r.disabled)
    .map((r) => r.command.replace('refactor.', ''));
const FILE = ['createMatching', 'makeFileLocal', 'renameFile'];

describe('parseHover (texts of clangd 22)', () => {
  it('reads the kind, the parameters and where a variable lives', () => {
    expect(
      parseHover('### function `add`\n\n---\n→ `int`\n\nParameters:\n\n- `int *a`\n- `int b`\n\n---\n```cpp\nx\n```'),
    ).toEqual(symbol('function', { parameters: true, pointers: true }));
    expect(parseHover('### variable `n`\n\n---\nType: `int`\n\n---\n```cpp\n// In add\nint n\n```')).toEqual(
      symbol('variable', { local: true }),
    );
    expect(parseHover('### variable `n`\n\n---\n```cpp\n// In namespace geo\nint n\n```')?.local).toBe(false);
    expect(parseHover('### macro `SQ`\n\n---\n```cpp\n#define SQ(x) ((x) * (x))\n```')?.functionLike).toBe(true);
    expect(parseHover('### macro `N`\n\n---\n```cpp\n#define N (4)\n```')?.functionLike).toBe(false);
  });
  it('knows nothing about other texts', () => {
    expect(parseHover('### `literal`\n\n---\nPassed as p')).toBeUndefined();
    expect(parseHover('')).toBeUndefined();
  });
});

describe('isName', () => {
  it('is an identifier, not a keyword', () => {
    expect(['area', '_x1', 'return', 'auto', 'include', '12', undefined].map(isName)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('refactoringsFor', () => {
  it('a call offers what changes the function, not what moves the code around the cursor', () => {
    const call = at({ word: 'add', symbol: symbol('function', { parameters: true }), role: 'use' });
    expect(ids(call)).toEqual([
      'inline',
      'inlineHere',
      'changeSignature',
      'introduceParameterObject',
      'toMemberFunction',
      'safeDelete',
      ...FILE,
    ]);
  });
  it('a definition can move; from a header to the source, and back', () => {
    const f = { word: 'add', symbol: symbol('function'), role: 'definition' } as const;
    expect(ids(at(f))).toContain('moveToHeader');
    expect(ids(at(f))).not.toContain('moveToSource');
    const inHeader = ids(at({ ...f, path: 'C:\\p\\a.h' }));
    expect(inHeader).toEqual(expect.arrayContaining(['moveToSource', 'moveToFile', 'moveToNamespace']));
    expect(inHeader).not.toContain('moveToHeader');
    expect(inHeader).not.toContain('makeFileLocal');
  });
  it('members and classes get the class refactorings, except in a .c file', () => {
    const field = { word: 'w', symbol: symbol('field') };
    expect(ids(at(field))).toEqual(expect.arrayContaining(['encapsulateField', 'extractClass', 'pullMembersUp']));
    expect(ids(at({ ...field, path: 'C:\\p\\a.c' }))).toEqual(['safeDelete', ...FILE]);
    expect(ids(at({ word: 'C', symbol: symbol('class') }))).toEqual(
      expect.arrayContaining(['extractInterface', 'extractSuperclass', 'pushMembersDown']),
    );
  });
  it('only local variables can be inlined; a macro converts by its form', () => {
    expect(ids(at({ word: 'n', symbol: symbol('variable', { local: true }) }))).toContain('inline');
    expect(ids(at({ word: 'n', symbol: symbol('variable') }))).not.toContain('inline');
    expect(ids(at({ word: 'N', symbol: symbol('macro') }))).toEqual(['macroToConstant', ...FILE]);
    expect(ids(at({ word: 'SQ', symbol: symbol('macro', { functionLike: true }) }))).toEqual([
      'macroToFunction',
      ...FILE,
    ]);
  });
  it('extracting shows everywhere, and works with a selection', () => {
    const extract = (c: CursorContext) =>
      refactoringsFor(c)[0]?.map((r) => [r.command, !!r.disabled] as [string, boolean]);
    expect(extract(at({}))).toEqual([
      ['refactor.extractFunction', true],
      ['refactor.extractVariable', true],
    ]);
    expect(extract(at({ selection: true }))?.map(([, off]) => off)).toEqual([false, false]);
    expect(ids(at({ literal: true }))).toEqual(['introduceConstant', ...FILE]);
  });
  it('an unknown name (no server yet) gets everything for a name; assembly gets nothing', () => {
    expect(ids(at({ word: 'x' }))).toEqual(
      expect.arrayContaining(['inline', 'changeSignature', 'encapsulateField', 'macroToFunction', 'safeDelete']),
    );
    expect(refactoringsFor(at({ path: 'C:\\p\\a.asm', word: 'x' }))).toEqual([]);
  });
});
