import { THEME_TOKENS, type ThemeFile } from '@opcode/api/theme-tokens';
import { describe, expect, it } from 'vitest';
import { fromTmTheme, fromVsCode, normHex, slug } from './convert.ts';

const base = (kind: 'dark' | 'light'): ThemeFile => ({
  name: kind,
  kind,
  tokens: Object.fromEntries(THEME_TOKENS.map((k) => [k, kind === 'dark' ? '#101010' : '#f0f0f0'])),
});

describe('theme import', () => {
  it('normalises colours', () => {
    expect(normHex('#ABC')).toBe('#aabbcc');
    expect(normHex('#11223344')).toBe('#11223344');
    expect(normHex('red')).toBeUndefined();
  });

  it('converts a VS Code theme (with comments and trailing commas)', () => {
    const t = fromVsCode(
      `{
        // a comment
        "name": "Test Dark",
        "type": "dark",
        "colors": { "editor.background": "#1e1e1e", "editor.foreground": "#d4d4d4", "focusBorder": "#007fd4", },
        "tokenColors": [
          { "scope": "comment", "settings": { "foreground": "#6a9955" } },
          { "scope": ["keyword.control", "storage.type"], "settings": { "foreground": "#c586c0" } },
          { "scope": "constant.numeric", "settings": { "foreground": "#b5cea8" } },
          { "scope": "entity.name.function", "settings": { "foreground": "#dcdcaa" } }
        ]
      }`,
      base('dark'),
    );
    expect(t.name).toBe('Test Dark');
    expect(t.kind).toBe('dark');
    expect(t.tokens['surface.0']).toBe('#1e1e1e');
    expect(t.tokens['syntax.comment']).toBe('#6a9955');
    expect(t.tokens['syntax.keyword']).toBe('#c586c0');
    // Assembly roles are derived from syntax roles.
    expect(t.tokens['asm.mnemonic.control']).toBe('#c586c0');
    expect(t.tokens['asm.immediate']).toBe('#b5cea8');
    expect(t.tokens['asm.mnemonic.data']).toBe('#dcdcaa');
    // Every token is defined.
    expect(THEME_TOKENS.filter((k) => !t.tokens[k])).toEqual([]);
  });

  it('converts a TextMate theme', () => {
    const t = fromTmTheme(
      `<?xml version="1.0" encoding="UTF-8"?>
      <plist version="1.0"><dict>
        <key>name</key><string>Paper</string>
        <key>settings</key><array>
          <dict><key>settings</key><dict>
            <key>background</key><string>#FAFAFA</string><key>foreground</key><string>#333333</string>
            <key>caret</key><string>#0066CC</string></dict></dict>
          <dict><key>scope</key><string>comment, punctuation.definition.comment</string>
            <key>settings</key><dict><key>foreground</key><string>#888888</string></dict></dict>
          <dict><key>scope</key><string>string</string>
            <key>settings</key><dict><key>foreground</key><string>#22863A</string></dict></dict>
        </array>
      </dict></plist>`,
      { dark: base('dark'), light: base('light') },
    );
    expect(t.name).toBe('Paper');
    expect(t.kind).toBe('light');
    expect(t.tokens['surface.0']).toBe('#fafafa');
    expect(t.tokens['accent.base']).toBe('#0066cc');
    expect(t.tokens['syntax.comment']).toBe('#888888');
    expect(t.tokens['syntax.string']).toBe('#22863a');
    expect(t.tokens['surface.1']).toBe('#f0f0f0'); // from the light base
    expect(() => fromTmTheme('<not xml', { dark: base('dark'), light: base('light') })).toThrow();
  });

  it('makes plugin ids', () => {
    expect(slug('Monokai Pro (Filter)!')).toBe('monokai-pro-filter');
  });
});
