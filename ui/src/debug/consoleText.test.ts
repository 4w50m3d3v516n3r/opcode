import { describe, expect, it } from 'vitest';
import { type ConsoleLine, ConsoleText } from './consoleText.ts';

function run(...parts: string[]): string {
  const lines: ConsoleLine[] = [];
  const t = new ConsoleText();
  for (const p of parts) t.program(lines, p);
  return lines.map((l) => l.text).join('');
}

describe('Debug Console text', () => {
  it('shows output without a newline, piece by piece on one line', () => {
    const lines: ConsoleLine[] = [];
    const t = new ConsoleText();
    for (let y = 1; y <= 20; y++) t.program(lines, String(y));
    expect(lines).toEqual([{ text: '1234567891011121314151617181920', category: 'stdout' }]);
  });

  it('erases with "\\b \\b", also when it arrives in pieces', () => {
    expect(run('abc', '\b \b').trimEnd()).toBe('ab');
    expect(run('abc', '\b', ' \b', '\b', ' ', '\b', 'X').trimEnd()).toBe('aX');
    expect(run('a', '\b \b\b \b\b \b', 'z')).toBe('z');
  });

  it('a carriage return overwrites the line; with a newline it ends it', () => {
    expect(run('\rprogress 9%', '\r', 'progress 10%')).toBe('progress 10%');
    expect(run('100%\r50%')).toBe('50%%');
    expect(run('one\r\ntwo\r', '\nthree')).toBe('one\ntwo\nthree');
  });

  it('does not reach back into a finished line', () => {
    expect(run('one\n', '\b\b', 'two')).toBe('one\ntwo');
  });

  it("keeps the program's line whole when messages come in the middle of it", () => {
    const lines: ConsoleLine[] = [];
    const t = new ConsoleText();
    t.program(lines, '123');
    t.message(lines, '$1 = 4\n', 'console');
    t.program(lines, '4\b \b\b \b');
    expect(lines.map((l) => l.text)).toEqual(['12  \n', '$1 = 4\n']);
    t.program(lines, '\nnext');
    t.message(lines, 'end\n', 'info');
    expect(lines.map((l) => l.text)).toEqual(['12  \n', '$1 = 4\n', 'next\n', 'end\n']);
    expect(lines.map((l) => l.category)).toEqual(['stdout', 'console', 'stdout', 'info']);
  });

  it('drops the oldest lines and still finds the unfinished one', () => {
    const lines: ConsoleLine[] = [];
    const t = new ConsoleText(3);
    t.program(lines, '1\n2\n3\n4');
    t.message(lines, 'm\n', 'info');
    t.program(lines, '5');
    expect(lines.map((l) => l.text)).toEqual(['3\n', '45\n', 'm\n']);
    t.message(lines, 'n\n', 'info');
    t.message(lines, 'o\n', 'info');
    t.program(lines, '6');
    expect(lines.map((l) => l.text)).toEqual(['n\n', 'o\n', '6']);
  });

  it('wraps a very long line', () => {
    const long = 'x'.repeat(3000);
    expect(run(long, long, long)).toBe(`${long.repeat(2)}\n${long}`);
  });
});
