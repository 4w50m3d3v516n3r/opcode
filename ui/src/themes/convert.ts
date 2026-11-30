/**
 * Import VS Code JSON themes and TextMate `.tmTheme` files (spec section 13)
 * as Opcode themes. Tokens a theme does not define come from the base theme
 * of the same kind; assembly roles are derived from the closest syntax roles.
 */
import { THEME_TOKENS, type ThemeFile, type ThemeToken } from '@opcode/api/theme-tokens';

type Tokens = Partial<Record<ThemeToken, string>>;

const HEX = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;

/** `#abc` → `#aabbcc`; `#rrggbbaa` kept; anything else → undefined. */
export function normHex(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  let s = v.trim();
  if (/^#[0-9a-fA-F]{3,4}$/.test(s)) s = `#${[...s.slice(1)].map((c) => c + c).join('')}`;
  return HEX.test(s) ? s.toLowerCase() : undefined;
}

/** Drop the alpha channel (syntax colours must be opaque). */
const opaque = (v: string | undefined) => (v && v.length === 9 ? v.slice(0, 7) : v);

/** TextMate scope → our syntax role. Order matters: the first match wins. */
const SCOPES: [RegExp, ThemeToken][] = [
  [/^comment/, 'syntax.comment'],
  [/^string/, 'syntax.string'],
  [/^constant\.numeric/, 'syntax.number'],
  [/^constant\.character\.escape/, 'syntax.constant'],
  [/^constant/, 'syntax.constant'],
  [/^keyword\.operator/, 'syntax.operator'],
  [/^keyword\.control\.directive|^meta\.preprocessor/, 'syntax.preprocessor'],
  [/^entity\.name\.function\.preprocessor|^entity\.name\.function\.macro|^support\.macro/, 'syntax.macro'],
  [/^keyword|^storage\.modifier/, 'syntax.keyword'],
  [/^storage\.type|^entity\.name\.type|^support\.type|^entity\.name\.class|^support\.class/, 'syntax.type'],
  [/^entity\.name\.function|^support\.function|^meta\.function-call/, 'syntax.function'],
  [/^entity\.name\.label|^entity\.name\.tag/, 'syntax.label'],
  [/^variable\.parameter|^variable/, 'syntax.variable'],
  [/^punctuation/, 'syntax.punctuation'],
];

function roleOf(scope: string): ThemeToken | undefined {
  for (const [re, role] of SCOPES) if (re.test(scope.trim())) return role;
  return undefined;
}

/** Fill everything the import did not define. */
export function complete(partial: Tokens, base: ThemeFile): Tokens {
  const t: Tokens = { ...partial };
  const pick = (...keys: ThemeToken[]) => keys.map((k) => t[k]).find(Boolean);
  // Assembly roles from syntax roles (an imported theme knows nothing about them).
  const derive: [ThemeToken, ThemeToken[]][] = [
    ['asm.mnemonic.data', ['syntax.function']],
    ['asm.mnemonic.arith', ['syntax.type', 'syntax.function']],
    ['asm.mnemonic.control', ['syntax.keyword']],
    ['asm.mnemonic.simd', ['syntax.macro', 'syntax.preprocessor', 'syntax.keyword']],
    ['asm.mnemonic.system', ['syntax.constant', 'syntax.number']],
    ['asm.register.gp', ['syntax.variable']],
    ['asm.register.simd', ['syntax.macro', 'syntax.type']],
    ['asm.register.segment', ['syntax.type']],
    ['asm.register.special', ['syntax.constant']],
    ['asm.directive', ['syntax.preprocessor', 'syntax.keyword']],
    ['asm.macro', ['syntax.macro', 'syntax.preprocessor']],
    ['asm.label', ['syntax.label', 'syntax.function']],
    ['asm.immediate', ['syntax.number']],
    ['asm.memory', ['syntax.operator', 'syntax.punctuation']],
    ['asm.sizeSuffix', ['syntax.comment']],
    ['asm.sigil', ['syntax.punctuation', 'syntax.operator']],
    ['syntax.label', ['syntax.function']],
    ['syntax.macro', ['syntax.preprocessor']],
    ['syntax.preprocessor', ['syntax.keyword']],
    ['syntax.punctuation', ['syntax.operator', 'text.secondary']],
    ['syntax.operator', ['syntax.punctuation', 'text.primary']],
    ['syntax.variable', ['text.primary']],
    ['syntax.constant', ['syntax.number']],
  ];
  for (const [k, from] of derive) if (!t[k]) t[k] = pick(...from);
  for (const k of THEME_TOKENS) if (!t[k]) t[k] = base.tokens[k];
  return t;
}

/** VS Code color theme JSON (`colors` + `tokenColors`; JSON with comments is accepted). */
export function fromVsCode(text: string, base: ThemeFile): ThemeFile {
  const stripped = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:"'])\/\/.*$/gm, '$1')
    .replace(/,(\s*[}\]])/g, '$1');
  const j = JSON.parse(stripped) as {
    name?: string;
    type?: string;
    colors?: Record<string, string>;
    tokenColors?: { scope?: string | string[]; settings?: { foreground?: string } }[];
  };
  const c = (k: string) => normHex(j.colors?.[k]);
  const t: Tokens = {};
  const set = (k: ThemeToken, v: string | undefined) => {
    if (v && !t[k]) t[k] = v;
  };
  set('surface.0', opaque(c('editor.background')));
  set('surface.1', opaque(c('sideBar.background') ?? c('panel.background')));
  set('surface.2', opaque(c('input.background') ?? c('dropdown.background')));
  set('surface.3', opaque(c('editorWidget.background') ?? c('menu.background')));
  set('window.background', opaque(c('titleBar.activeBackground') ?? c('activityBar.background')));
  set('text.primary', opaque(c('editor.foreground') ?? c('foreground')));
  set('text.secondary', opaque(c('sideBar.foreground') ?? c('descriptionForeground')));
  set('text.muted', opaque(c('descriptionForeground') ?? c('editorLineNumber.foreground')));
  set('text.disabled', opaque(c('disabledForeground') ?? c('editorLineNumber.foreground')));
  set('accent.base', opaque(c('focusBorder') ?? c('button.background') ?? c('activityBarBadge.background')));
  set('text.onAccent', opaque(c('button.foreground')));
  set('focus.ring', opaque(c('focusBorder')));
  set('surface.selected', c('list.activeSelectionBackground') ?? c('editor.selectionBackground'));
  set('surface.hover', c('list.hoverBackground'));
  set('border.subtle', c('panel.border') ?? c('sideBar.border'));
  set('border.strong', c('editorWidget.border') ?? c('contrastBorder'));
  set('diag.error', opaque(c('editorError.foreground') ?? c('errorForeground')));
  set('diag.warning', opaque(c('editorWarning.foreground')));
  set('diag.info', opaque(c('editorInfo.foreground')));
  set('diag.success', opaque(c('gitDecoration.addedResourceForeground') ?? c('terminal.ansiGreen')));
  for (const rule of j.tokenColors ?? []) {
    const fg = opaque(normHex(rule.settings?.foreground));
    if (!fg) continue;
    const scopes = Array.isArray(rule.scope) ? rule.scope : (rule.scope ?? '').split(',');
    for (const sc of scopes) {
      const role = roleOf(sc);
      if (role) set(role, fg);
    }
  }
  if (t['accent.base']) {
    set('accent.text', t['accent.base']);
    set('accent.hover', t['accent.base']);
    set('accent.muted', `${t['accent.base']}29`);
  }
  const kind = j.type === 'light' ? 'light' : j.type === 'hc' || j.type === 'hcDark' ? 'high-contrast' : 'dark';
  return { name: j.name ?? 'Imported theme', kind, tokens: complete(t, base) };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e] ?? '');

/**
 * Parse the property-list subset `.tmTheme` files use (dict, key, string,
 * array, true/false, integer/real) into plain values. No DOM needed.
 */
export function parsePlist(xml: string): unknown {
  const body = xml
    .replace(/<\?xml[\s\S]*?\?>/, '')
    .replace(/<!DOCTYPE[\s\S]*?>/, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  const tokens = [...body.matchAll(/<(\/?)([a-zA-Z]+)\s*(\/?)>|([^<]+)/g)];
  let i = 0;
  const skipText = () => {
    while (i < tokens.length && (tokens[i] as RegExpMatchArray)[4] !== undefined) i++;
  };
  const value = (): unknown => {
    skipText();
    const m = tokens[i++];
    if (!m || m[1]) throw new Error('not a valid .tmTheme (XML) file');
    const tag = m[2] as string;
    if (m[3]) return tag === 'true' ? true : tag === 'false' ? false : tag === 'dict' ? {} : tag === 'array' ? [] : '';
    const close = () => {
      skipText();
      const c = tokens[i++];
      if (!c?.[1] || c[2] !== tag) throw new Error(`not a valid .tmTheme: expected </${tag}>`);
    };
    switch (tag) {
      case 'plist': {
        const v = value();
        close();
        return v;
      }
      case 'dict': {
        const out: Record<string, unknown> = {};
        for (;;) {
          skipText();
          const n = tokens[i];
          if (n?.[1] && n[2] === 'dict') {
            i++;
            return out;
          }
          if (n?.[2] !== 'key') throw new Error('not a valid .tmTheme: expected <key>');
          const k = value() as string;
          out[k] = value();
        }
      }
      case 'array': {
        const out: unknown[] = [];
        for (;;) {
          skipText();
          const n = tokens[i];
          if (n?.[1] && n[2] === 'array') {
            i++;
            return out;
          }
          if (!n) throw new Error('not a valid .tmTheme: unclosed <array>');
          out.push(value());
        }
      }
      default: {
        // key, string, integer, real, date, data: text content.
        let text = '';
        while (i < tokens.length && (tokens[i] as RegExpMatchArray)[4] !== undefined)
          text += (tokens[i++] as RegExpMatchArray)[4];
        close();
        return unescapeXml(text.trim());
      }
    }
  };
  const v = value();
  if (typeof v !== 'object' || v === null) throw new Error('not a .tmTheme property list');
  return v;
}

/** Luminance-based guess for themes that do not say whether they are light. */
function isLight(hex: string | undefined): boolean {
  if (!hex) return false;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (b as number) > 140;
}

export function fromTmTheme(xml: string, bases: { dark: ThemeFile; light: ThemeFile }): ThemeFile {
  const p = parsePlist(xml) as { name?: string; settings?: { scope?: string; settings?: Record<string, string> }[] };
  if (!Array.isArray(p.settings)) throw new Error('not a .tmTheme: no settings');
  const t: Tokens = {};
  const set = (k: ThemeToken, v: string | undefined) => {
    if (v && !t[k]) t[k] = v;
  };
  const global = p.settings?.find((s) => !s.scope)?.settings ?? {};
  set('surface.0', opaque(normHex(global.background)));
  set('text.primary', opaque(normHex(global.foreground)));
  set('accent.base', opaque(normHex(global.caret)));
  set('surface.selected', normHex(global.selection));
  set('surface.hover', normHex(global.lineHighlight));
  for (const rule of p.settings ?? []) {
    if (!rule.scope) continue;
    const fg = opaque(normHex(rule.settings?.foreground));
    if (!fg) continue;
    for (const sc of rule.scope.split(',')) {
      const role = roleOf(sc);
      if (role) set(role, fg);
    }
  }
  const light = isLight(t['surface.0']);
  if (t['accent.base']) {
    set('accent.text', t['accent.base']);
    set('accent.hover', t['accent.base']);
    set('accent.muted', `${t['accent.base']}29`);
  }
  // Panels: the editor background, slightly shifted (a .tmTheme only knows the editor).
  return {
    name: p.name ?? 'Imported theme',
    kind: light ? 'light' : 'dark',
    tokens: complete(t, light ? bases.light : bases.dark),
  };
}

/** `My Theme!` → `my-theme`. */
export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'theme'
  );
}
