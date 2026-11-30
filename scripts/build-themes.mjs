// Generates the bundled palette themes (spec section 13) into
// plugins/themes-core/themes/ from their published palettes, mapping each
// palette's colours onto Opcode's semantic tokens (UI, syntax, assembly).
// Colours that miss WCAG AA (4.5:1) on the editor and panel surfaces are
// nudged in lightness until they pass; the changes are listed in
// plugins/themes-core/THEMES.md. The flagship Opcode themes are hand-made
// and not generated.
//   node scripts/build-themes.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'plugins', 'themes-core', 'themes');

// ---- colour helpers ----
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const rgb2hex = (c) =>
  `#${c
    .map((v) =>
      Math.round(Math.min(255, Math.max(0, v)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const mix = (a, b, t) => rgb2hex(hex2rgb(a).map((v, i) => v + (hex2rgb(b)[i] - v) * t));
function lum(h) {
  const [r, g, b] = hex2rgb(h).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
function toHsl(h) {
  const [r, g, b] = hex2rgb(h).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue / 6, s, l];
}
function fromHsl([h, s, l]) {
  if (s === 0) return rgb2hex([l, l, l].map((v) => v * 255));
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    const u = (t + 1) % 1;
    if (u < 1 / 6) return p + (q - p) * 6 * u;
    if (u < 1 / 2) return q;
    if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
    return p;
  };
  return rgb2hex([f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => v * 255));
}
/** Raise (dark themes) or lower (light) only the lightness, keeping hue and
 *  saturation, until `fg` reaches AA on every background. */
function readable(fg, bgs, dark, min = 4.6) {
  let c = fg;
  const [h, s, l0] = toHsl(fg);
  for (let i = 1; i <= 100 && bgs.some((b) => contrast(c, b) < min); i++)
    c = fromHsl([h, s, Math.min(1, Math.max(0, l0 + (dark ? 0.01 : -0.01) * i))]);
  return c;
}

// ---- palettes (published values; licences in THEMES.md) ----
const PALETTES = [
  {
    id: 'solarized-dark',
    name: 'Solarized Dark',
    kind: 'dark',
    bg: '#002b36',
    fg: '#93a1a1',
    comment: '#586e75',
    accent: '#268bd2',
    c: {
      red: '#dc322f',
      orange: '#cb4b16',
      yellow: '#b58900',
      green: '#859900',
      cyan: '#2aa198',
      blue: '#268bd2',
      purple: '#6c71c4',
      pink: '#d33682',
    },
  },
  {
    id: 'solarized-light',
    name: 'Solarized Light',
    kind: 'light',
    bg: '#fdf6e3',
    fg: '#586e75',
    comment: '#93a1a1',
    accent: '#268bd2',
    c: {
      red: '#dc322f',
      orange: '#cb4b16',
      yellow: '#b58900',
      green: '#859900',
      cyan: '#2aa198',
      blue: '#268bd2',
      purple: '#6c71c4',
      pink: '#d33682',
    },
  },
  {
    id: 'nord',
    name: 'Nord',
    kind: 'dark',
    bg: '#2e3440',
    fg: '#d8dee9',
    comment: '#616e88',
    accent: '#88c0d0',
    c: {
      red: '#bf616a',
      orange: '#d08770',
      yellow: '#ebcb8b',
      green: '#a3be8c',
      cyan: '#8fbcbb',
      blue: '#81a1c1',
      purple: '#b48ead',
      pink: '#b48ead',
    },
  },
  {
    id: 'gruvbox-dark',
    name: 'Gruvbox Dark',
    kind: 'dark',
    bg: '#282828',
    fg: '#ebdbb2',
    comment: '#928374',
    accent: '#fe8019',
    c: {
      red: '#fb4934',
      orange: '#fe8019',
      yellow: '#fabd2f',
      green: '#b8bb26',
      cyan: '#8ec07c',
      blue: '#83a598',
      purple: '#d3869b',
      pink: '#d3869b',
    },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    kind: 'dark',
    bg: '#282a36',
    fg: '#f8f8f2',
    comment: '#6272a4',
    accent: '#bd93f9',
    c: {
      red: '#ff5555',
      orange: '#ffb86c',
      yellow: '#f1fa8c',
      green: '#50fa7b',
      cyan: '#8be9fd',
      blue: '#8be9fd',
      purple: '#bd93f9',
      pink: '#ff79c6',
    },
  },
  {
    id: 'one-dark',
    name: 'One Dark (style)',
    kind: 'dark',
    bg: '#282c34',
    fg: '#abb2bf',
    comment: '#5c6370',
    accent: '#61afef',
    c: {
      red: '#e06c75',
      orange: '#d19a66',
      yellow: '#e5c07b',
      green: '#98c379',
      cyan: '#56b6c2',
      blue: '#61afef',
      purple: '#c678dd',
      pink: '#c678dd',
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night (style)',
    kind: 'dark',
    bg: '#1a1b26',
    fg: '#c0caf5',
    comment: '#565f89',
    accent: '#7aa2f7',
    c: {
      red: '#f7768e',
      orange: '#ff9e64',
      yellow: '#e0af68',
      green: '#9ece6a',
      cyan: '#7dcfff',
      blue: '#7aa2f7',
      purple: '#bb9af7',
      pink: '#bb9af7',
    },
  },
];

const adjustments = [];

function build(p) {
  const dark = p.kind !== 'light';
  const ink = dark ? '#ffffff' : '#000000';
  const s0 = p.bg;
  const s1 = mix(p.bg, p.fg, dark ? 0.045 : 0.04);
  const s2 = mix(p.bg, p.fg, dark ? 0.09 : 0.08);
  const s3 = mix(p.bg, p.fg, dark ? 0.125 : 0.11);
  const surfaces = [s0, s1, s2, s3];
  const editor = [s0, s1];
  const fix = (name, color, bgs = editor) => {
    const out = readable(color, bgs, dark);
    if (out !== color) adjustments.push(`${p.name}: ${name} ${color} → ${out}`);
    return out;
  };
  const { red, orange, yellow, green, cyan, blue, purple, pink } = p.c;
  const accentText = fix('accent.text', p.accent, [s1]);
  const onAccent = [p.bg, '#000000', '#ffffff'].sort((a, b) => contrast(b, p.accent) - contrast(a, p.accent))[0];
  const t = {
    'window.background': mix(p.bg, dark ? '#000000' : '#ffffff', dark ? 0.2 : 0.3),
    'chrome.translucent': `${s1}b3`,
    'surface.0': s0,
    'surface.1': s1,
    'surface.2': s2,
    'surface.3': s3,
    'surface.hover': dark ? '#ffffff0d' : '#0000000a',
    'surface.active': dark ? '#ffffff17' : '#00000014',
    'surface.selected': `${p.accent}2e`,
    'border.subtle': `${p.fg}1a`,
    'border.strong': `${p.fg}33`,
    'focus.ring': p.accent,
    'shadow.color': dark ? '#000000a6' : '#00000033',
    'scrollbar.thumb': `${p.fg}2e`,
    'text.primary': fix('text.primary', p.fg, surfaces),
    'text.secondary': fix('text.secondary', mix(p.fg, p.bg, 0.2), surfaces),
    'text.muted': fix('text.muted', mix(p.fg, p.bg, 0.35), surfaces),
    'text.disabled': mix(p.fg, p.bg, 0.6),
    'text.onAccent': onAccent,
    'accent.base': p.accent,
    'accent.hover': mix(p.accent, ink, 0.15),
    'accent.muted': `${p.accent}29`,
    'accent.text': accentText,
    'diag.error': fix('diag.error', red),
    'diag.warning': fix('diag.warning', yellow),
    'diag.info': fix('diag.info', blue),
    'diag.hint': fix('diag.hint', p.comment),
    'diag.success': fix('diag.success', green),
    'syntax.comment': fix('syntax.comment', p.comment),
    'syntax.keyword': fix('syntax.keyword', purple),
    'syntax.string': fix('syntax.string', green),
    'syntax.number': fix('syntax.number', orange),
    'syntax.type': fix('syntax.type', yellow),
    'syntax.function': fix('syntax.function', blue),
    'syntax.variable': fix('syntax.variable', p.fg),
    'syntax.constant': fix('syntax.constant', orange),
    'syntax.operator': fix('syntax.operator', mix(p.fg, p.bg, 0.15)),
    'syntax.punctuation': fix('syntax.punctuation', mix(p.fg, p.bg, 0.25)),
    'syntax.preprocessor': fix('syntax.preprocessor', pink),
    'syntax.macro': fix('syntax.macro', pink),
    'syntax.label': fix('syntax.label', yellow),
    'asm.mnemonic.data': fix('asm.mnemonic.data', blue),
    'asm.mnemonic.arith': fix('asm.mnemonic.arith', cyan),
    'asm.mnemonic.control': fix('asm.mnemonic.control', red),
    'asm.mnemonic.simd': fix('asm.mnemonic.simd', purple),
    'asm.mnemonic.system': fix('asm.mnemonic.system', orange),
    'asm.register.gp': fix('asm.register.gp', yellow),
    'asm.register.simd': fix('asm.register.simd', pink),
    'asm.register.segment': fix('asm.register.segment', cyan),
    'asm.register.special': fix('asm.register.special', red),
    'asm.directive': fix('asm.directive', purple),
    'asm.macro': fix('asm.macro', pink),
    'asm.label': fix('asm.label', yellow),
    'asm.immediate': fix('asm.immediate', orange),
    'asm.memory': fix('asm.memory', mix(p.fg, p.bg, 0.15)),
    'asm.sizeSuffix': fix('asm.sizeSuffix', p.comment),
    'asm.sigil': fix('asm.sigil', mix(p.fg, p.bg, 0.25)),
  };
  return { name: p.name, kind: p.kind, tokens: t };
}

/** High contrast: pure black and white with bright, distinct roles (not generated from a palette). */
const HC = {
  name: 'High Contrast',
  kind: 'high-contrast',
  tokens: {
    'window.background': '#000000',
    'chrome.translucent': '#000000',
    'surface.0': '#000000',
    'surface.1': '#000000',
    'surface.2': '#0a0a0a',
    'surface.3': '#121212',
    'surface.hover': '#ffffff1f',
    'surface.active': '#ffffff33',
    'surface.selected': '#00e5ff40',
    'border.subtle': '#ffffff99',
    'border.strong': '#ffffff',
    'focus.ring': '#ffff00',
    'shadow.color': '#000000',
    'scrollbar.thumb': '#ffffffaa',
    'text.primary': '#ffffff',
    'text.secondary': '#f0f0f0',
    'text.muted': '#d8d8d8',
    'text.disabled': '#8a8a8a',
    'text.onAccent': '#000000',
    'accent.base': '#ffff00',
    'accent.hover': '#ffff80',
    'accent.muted': '#ffff0033',
    'accent.text': '#ffff00',
    'diag.error': '#ff6060',
    'diag.warning': '#ffd000',
    'diag.info': '#6fc3ff',
    'diag.hint': '#d0d0d0',
    'diag.success': '#40ff80',
    'syntax.comment': '#7cfc7c',
    'syntax.keyword': '#6fc3ff',
    'syntax.string': '#ffb070',
    'syntax.number': '#b5ffb5',
    'syntax.type': '#4fffff',
    'syntax.function': '#ffff80',
    'syntax.variable': '#ffffff',
    'syntax.constant': '#b5ffb5',
    'syntax.operator': '#ffffff',
    'syntax.punctuation': '#e0e0e0',
    'syntax.preprocessor': '#ff9cff',
    'syntax.macro': '#ff9cff',
    'syntax.label': '#ffff00',
    'asm.mnemonic.data': '#6fc3ff',
    'asm.mnemonic.arith': '#4fffff',
    'asm.mnemonic.control': '#ff8080',
    'asm.mnemonic.simd': '#ff9cff',
    'asm.mnemonic.system': '#ffb070',
    'asm.register.gp': '#ffff80',
    'asm.register.simd': '#ffc0ff',
    'asm.register.segment': '#a0ffff',
    'asm.register.special': '#ffa0a0',
    'asm.directive': '#c8a8ff',
    'asm.macro': '#ff9cff',
    'asm.label': '#ffff00',
    'asm.immediate': '#b5ffb5',
    'asm.memory': '#ffffff',
    'asm.sizeSuffix': '#d0d0d0',
    'asm.sigil': '#e0e0e0',
  },
};

for (const p of PALETTES) writeFileSync(join(OUT, `${p.id}.json`), `${JSON.stringify(build(p), null, 2)}\n`);
writeFileSync(join(OUT, 'high-contrast.json'), `${JSON.stringify(HC, null, 2)}\n`);

const notes = `# Bundled themes

Generated by \`scripts/build-themes.mjs\` (except Opcode Dark/Light and High
Contrast, which are hand-made). Each palette's colours are mapped onto
Opcode's semantic tokens; colours below WCAG AA (4.5:1) on the editor and
panel surfaces were moved in lightness until they pass:

${adjustments.length ? adjustments.map((a) => `- ${a}`).join('\n') : '- none'}

| Theme | Palette | Licence |
| --- | --- | --- |
| Solarized Dark / Light | Solarized, Ethan Schoonover | MIT |
| Nord | Nord, Arctic Ice Studio and Sven Greb | MIT |
| Gruvbox Dark | gruvbox, Pavel Pertsev (morhetz) | MIT |
| Dracula | Dracula Theme, Zeno Rocha and contributors | MIT |
| One Dark (style) | Atom One Dark palette, GitHub Inc. | MIT |
| Tokyo Night (style) | Tokyo Night, enkia | MIT |

Only colour values are used (not code or files). "(style)" marks themes that
follow a palette without claiming to be the original.
`;
writeFileSync(join(ROOT, 'plugins', 'themes-core', 'THEMES.md'), notes);
console.log(`wrote ${PALETTES.length + 1} themes; ${adjustments.length} colours adjusted for AA`);
