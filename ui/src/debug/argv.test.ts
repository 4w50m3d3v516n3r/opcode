import { describe, expect, it } from 'vitest';
import { quoteArg, splitArgs } from './argv.ts';

describe('program arguments', () => {
  it('splits on whitespace and groups quotes', () => {
    expect(splitArgs('  -n 5   "my file.txt" x"y z"w ')).toEqual(['-n', '5', 'my file.txt', 'xy zw']);
  });
  it('keeps backslashes in paths and reads \\" as a quote', () => {
    expect(splitArgs('C:dira.txt say\\"hi')).toEqual(['C:dira.txt', 'say"hi']);
  });
  it('keeps empty quoted arguments', () => {
    expect(splitArgs('a "" b')).toEqual(['a', '', 'b']);
    expect(splitArgs('   ')).toEqual([]);
  });
  it('quotes back what needs it', () => {
    const args = ['plain', 'two words', '', 'q"uote'];
    expect(args.map(quoteArg).join(' ')).toBe('plain "two words" "" "q\\"uote"');
    expect(splitArgs(args.map(quoteArg).join(' '))).toEqual(args);
  });
});
