import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THEME_TOKENS, type ThemeFile } from '@opcode/api/theme-tokens';
import { describe, expect, it } from 'vitest';
import { contrast } from './color.ts';

const dir = join(import.meta.dirname, '../../../plugins/themes-core/themes');
const themes = readdirSync(dir).map((f) => ({
  file: f,
  theme: JSON.parse(readFileSync(join(dir, f), 'utf8')) as ThemeFile,
}));

const AA = 4.5;
const TEXT = ['text.primary', 'text.secondary', 'text.muted'] as const;
const SURFACES = ['surface.0', 'surface.1', 'surface.2', 'surface.3'] as const;

describe.each(themes)('bundled theme $file', ({ theme }) => {
  const t = theme.tokens as Record<string, string>;
  const c = (fg: string, bg: string) => contrast(t[fg] as string, t[bg] as string);

  it('defines every token', () => {
    expect(THEME_TOKENS.filter((k) => !t[k])).toEqual([]);
  });

  it('text meets WCAG AA on every surface', () => {
    for (const fg of TEXT) for (const bg of SURFACES) expect(c(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AA);
  });

  it('syntax, asm and diagnostic colors meet AA on the editor and panel surfaces', () => {
    const roles = Object.keys(t).filter((k) => /^(syntax|asm|diag)\./.test(k));
    for (const fg of roles)
      for (const bg of ['surface.0', 'surface.1']) expect(c(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(AA);
  });

  it('accent text and on-accent text are readable', () => {
    expect(c('accent.text', 'surface.1')).toBeGreaterThanOrEqual(AA);
    expect(c('text.onAccent', 'accent.base')).toBeGreaterThanOrEqual(AA);
  });
});
