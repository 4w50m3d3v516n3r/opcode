/**
 * Keybindings: normalization, display formatting, and a resolver with chord
 * support ("ctrl+k ctrl+t"). Keys come from `KeyboardEvent.code` so bindings
 * follow physical key positions, independent of the keyboard layout.
 */
import { mark, tr } from '../i18n/i18n.ts';

export interface Keybinding {
  key: string;
  command: string;
  args?: unknown;
  /** Where it came from: 'default', 'plugin:<id>', 'user'. */
  source: string;
}

const MODIFIERS = ['ctrl', 'shift', 'alt', 'meta'] as const;

const CODE_NAMES: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: 'space',
  Enter: 'enter',
  Escape: 'escape',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'delete',
  Insert: 'insert',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  NumpadAdd: 'numpad_add',
  NumpadSubtract: 'numpad_subtract',
};

const KEY_ALIASES: Record<string, string> = {
  control: 'ctrl',
  cmd: 'meta',
  win: 'meta',
  esc: 'escape',
  return: 'enter',
  plus: '=',
};

/** Normalize one chord part: modifiers in canonical order, lowercase. */
function normalizePart(part: string): string {
  const pieces = part
    .toLowerCase()
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => KEY_ALIASES[p] ?? p);
  const mods = MODIFIERS.filter((m) => pieces.includes(m));
  const keys = pieces.filter((p) => !(MODIFIERS as readonly string[]).includes(p));
  return [...mods, ...keys].join('+');
}

export function normalizeKey(key: string): string {
  return key.trim().split(/\s+/).map(normalizePart).join(' ');
}

export interface KeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

/** Turn a keydown event into a normalized key string, or null for a bare modifier. */
const IGNORED_CODES = new Set(['NumLock', 'CapsLock', 'ScrollLock']);

export function eventToKey(e: KeyEventLike): string | null {
  // Lock keys never form bindings, and must not break a pending chord.
  // Synthetic events may carry an empty `code`, so check `key` too.
  if (IGNORED_CODES.has(e.code) || IGNORED_CODES.has(e.key)) return null;
  let name: string | undefined;
  if (/^Key[A-Z]$/.test(e.code)) name = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) name = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) name = `numpad${e.code.slice(6)}`;
  else if (/^F\d{1,2}$/.test(e.code)) name = e.code.toLowerCase();
  else name = CODE_NAMES[e.code];
  if (!name) {
    const k = e.key.toLowerCase();
    if (['control', 'shift', 'alt', 'meta', 'os', 'altgraph', 'dead', 'unidentified'].includes(k)) return null;
    name = k;
  }
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.shiftKey) mods.push('shift');
  if (e.altKey) mods.push('alt');
  if (e.metaKey) mods.push('meta');
  return [...mods, name].join('+');
}

/** As the keyboard is labelled: German keyboards say Strg, Umschalt, Entf. */
const DISPLAY: Record<string, string> = {
  ctrl: mark('Ctrl'),
  shift: mark('Shift'),
  alt: 'Alt',
  meta: 'Win',
  escape: 'Esc',
  enter: mark('Enter'),
  space: mark('Space'),
  break: mark('Break'),
  delete: mark('Del'),
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  '=': '=',
};

export function formatKey(key: string): string {
  return normalizeKey(key)
    .split(' ')
    .map((part) =>
      part
        .split('+')
        .map((p) => (DISPLAY[p] ? tr(DISPLAY[p]) : p.toUpperCase()))
        .join('+'),
    )
    .join(' ');
}

export type ResolveResult =
  | { kind: 'none' }
  | { kind: 'pending'; prefix: string }
  | { kind: 'match'; binding: Keybinding };

/**
 * Later bindings win over earlier ones for the same key, so the order of
 * sources is: defaults, then plugins, then user.
 */
export class KeybindingResolver {
  private readonly byKey = new Map<string, Keybinding>();
  private readonly prefixes = new Set<string>();
  private pending: string | null = null;

  constructor(bindings: readonly Keybinding[]) {
    for (const b of bindings) {
      const key = normalizeKey(b.key);
      this.byKey.set(key, { ...b, key });
      const parts = key.split(' ');
      if (parts.length > 1) this.prefixes.add(parts[0] as string);
    }
  }

  /** Feed one normalized key press. */
  press(key: string): ResolveResult {
    if (this.pending) {
      const full = `${this.pending} ${key}`;
      this.pending = null;
      const b = this.byKey.get(full);
      return b ? { kind: 'match', binding: b } : { kind: 'none' };
    }
    if (this.prefixes.has(key)) {
      this.pending = key;
      return { kind: 'pending', prefix: key };
    }
    const b = this.byKey.get(key);
    return b ? { kind: 'match', binding: b } : { kind: 'none' };
  }

  cancelPending(): void {
    this.pending = null;
  }

  /** First key binding for a command (with these args, when given), for display. */
  keyFor(command: string, args?: unknown): string | undefined {
    const want = args === undefined ? undefined : JSON.stringify(args);
    for (const [key, b] of this.byKey) {
      if (b.command === command && (want === undefined || JSON.stringify(b.args) === want)) return key;
    }
    return undefined;
  }

  all(): Keybinding[] {
    return [...this.byKey.values()];
  }
}

/** Bindings whose key is shadowed by a later binding (for conflict reporting). */
export function findConflicts(
  bindings: readonly Keybinding[],
): { key: string; winner: Keybinding; losers: Keybinding[] }[] {
  const groups = new Map<string, Keybinding[]>();
  for (const b of bindings) {
    const key = normalizeKey(b.key);
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  const out: { key: string; winner: Keybinding; losers: Keybinding[] }[] = [];
  for (const [key, list] of groups) {
    const distinct = list.filter((b, i) => list.findIndex((o) => o.command === b.command) === i);
    if (distinct.length > 1) out.push({ key, winner: distinct.at(-1) as Keybinding, losers: distinct.slice(0, -1) });
  }
  return out;
}
