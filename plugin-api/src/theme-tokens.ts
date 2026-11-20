/**
 * Semantic theme tokens. Every theme defines all of them; UI code references
 * them only through CSS custom properties (`--op-surface-1`, …).
 */
export const THEME_TOKENS = [
  // Surfaces & structure
  'window.background',
  'chrome.translucent',
  'surface.0',
  'surface.1',
  'surface.2',
  'surface.3',
  'surface.hover',
  'surface.active',
  'surface.selected',
  'border.subtle',
  'border.strong',
  'focus.ring',
  'shadow.color',
  'scrollbar.thumb',
  // Text
  'text.primary',
  'text.secondary',
  'text.muted',
  'text.disabled',
  'text.onAccent',
  // Accent
  'accent.base',
  'accent.hover',
  'accent.muted',
  'accent.text',
  // Diagnostics
  'diag.error',
  'diag.warning',
  'diag.info',
  'diag.hint',
  'diag.success',
  // Syntax roles (C/C++ and general)
  'syntax.comment',
  'syntax.keyword',
  'syntax.string',
  'syntax.number',
  'syntax.type',
  'syntax.function',
  'syntax.variable',
  'syntax.constant',
  'syntax.operator',
  'syntax.punctuation',
  'syntax.preprocessor',
  'syntax.macro',
  'syntax.label',
  // Assembly roles
  'asm.mnemonic.data',
  'asm.mnemonic.arith',
  'asm.mnemonic.control',
  'asm.mnemonic.simd',
  'asm.mnemonic.system',
  'asm.register.gp',
  'asm.register.simd',
  'asm.register.segment',
  'asm.register.special',
  'asm.directive',
  'asm.macro',
  'asm.label',
  'asm.immediate',
  'asm.memory',
  'asm.sizeSuffix',
  'asm.sigil',
] as const;

export type ThemeToken = (typeof THEME_TOKENS)[number];

export interface ThemeFile {
  name: string;
  kind: 'dark' | 'light' | 'high-contrast';
  tokens: Partial<Record<ThemeToken, string>>;
}

export function tokenToCssVar(token: ThemeToken): string {
  return `--op-${token.replace(/\./g, '-')}`;
}
