/**
 * Themes are static plugin contributions (JSON). Applying one writes all
 * tokens as CSS custom properties in a single <style> element, so a switch is
 * one style recalculation. Tokens a theme leaves out keep the CSS defaults
 * from base.css.
 */
import { THEME_TOKENS, type ThemeFile, type ThemeToken, tokenToCssVar } from '@opcode/api/theme-tokens';
import { createSignal } from 'solid-js';
import { type DiscoveredPlugin, ipc, pluginUrl } from './ipc.ts';
import { log } from './log.ts';

export interface ThemeEntry {
  id: string;
  label: string;
  kind: 'dark' | 'light' | 'high-contrast';
  pluginId: string;
  path: string;
}

export const FALLBACK_THEME = 'opcode-dark';
const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const [themes, setThemes] = createSignal<ThemeEntry[]>([]);
const [currentTheme, setCurrentTheme] = createSignal<ThemeEntry | null>(null);
/** Token values of the applied theme (for consumers that cannot read CSS, like Monaco and xterm). */
const [currentTokens, setCurrentTokens] = createSignal<Record<string, string>>({});

export { currentTheme, currentTokens, themes };

const cache = new Map<string, ThemeFile>();

export function setAvailableThemes(plugins: DiscoveredPlugin[]): void {
  setThemes(plugins.flatMap((p) => p.manifest.contributes.themes.map((t) => ({ ...t, pluginId: p.manifest.id }))));
}

async function load(entry: ThemeEntry): Promise<ThemeFile> {
  const hit = cache.get(entry.id);
  if (hit) return hit;
  const res = await fetch(pluginUrl(entry.pluginId, entry.path));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const file = (await res.json()) as ThemeFile;
  cache.set(entry.id, file);
  return file;
}

function styleElement(): HTMLStyleElement {
  let el = document.getElementById('op-theme') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'op-theme';
    document.head.appendChild(el);
  }
  return el;
}

/** Apply a theme by id. Unknown ids fall back to the default theme. */
export async function applyTheme(id: string): Promise<void> {
  const list = themes();
  const entry = list.find((t) => t.id === id) ?? list.find((t) => t.id === FALLBACK_THEME) ?? list[0];
  if (!entry) {
    log.warn('no themes available; using built-in defaults');
    return;
  }
  if (entry.id !== id) log.warn(`theme '${id}' not found; using '${entry.id}'`);
  let file: ThemeFile;
  try {
    file = await load(entry);
  } catch (e) {
    log.error(`could not load theme '${entry.id}': ${e instanceof Error ? e.message : e}`);
    return;
  }
  setCurrentFile(file);
  applyThemeFile(entry, file);
}

const [currentFile, setCurrentFile] = createSignal<ThemeFile | null>(null);

/** The applied theme's file (the theme editor starts from it). */
export { currentFile as currentThemeFile };

/** Apply theme tokens (a bundled theme, or the theme editor's live preview). */
export function applyThemeFile(entry: ThemeEntry, file: ThemeFile): void {
  const decls: string[] = [];
  const missing: ThemeToken[] = [];
  for (const token of THEME_TOKENS) {
    const value = file.tokens[token];
    if (value && HEX.test(value)) decls.push(`${tokenToCssVar(token)}:${value}`);
    else missing.push(token);
  }
  if (missing.length) log.warn(`theme '${entry.id}' is missing or has invalid tokens: ${missing.join(', ')}`);
  styleElement().textContent = `:root{${decls.join(';')}}`;
  setCurrentTokens(
    Object.fromEntries(THEME_TOKENS.filter((k) => !missing.includes(k)).map((k) => [k, file.tokens[k] as string])),
  );
  document.documentElement.dataset.themeKind = entry.kind;
  document.documentElement.style.colorScheme = entry.kind === 'light' ? 'light' : 'dark';
  setCurrentTheme(entry);
  void ipc.windowSetThemeKind(entry.kind).catch(() => {});
}
