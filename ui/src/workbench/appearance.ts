/** Applies appearance settings (fonts, zoom, motion, material, theme) to the document. */
import { settings } from '../core/settings.ts';
import { applyTheme, FALLBACK_THEME } from '../core/theme.ts';

const root = () => document.documentElement;

function reducedMotion(): boolean {
  const v = settings.get<string>('workbench.reducedMotion');
  if (v === 'on') return true;
  if (v === 'off') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function applyAppearance(): void {
  const r = root();
  r.style.setProperty('--op-font-ui', settings.get<string>('ui.fontFamily'));
  r.style.setProperty('--op-font-ui-size', `${settings.get<number>('ui.fontSize')}px`);
  r.style.setProperty('--op-font-code', settings.get<string>('editor.fontFamily'));
  r.style.setProperty('--op-font-code-size', `${settings.get<number>('editor.fontSize')}px`);
  r.style.setProperty('--op-ligatures', settings.get<boolean>('editor.fontLigatures') ? 'normal' : 'none');
  r.style.zoom = String((settings.get<number>('window.zoom') ?? 100) / 100);
  r.dataset.material = settings.get<string>('window.material') ?? 'none';
  r.dataset.reducedMotion = String(reducedMotion());
}

const APPEARANCE_KEYS = /^(ui\.|editor\.font|window\.(zoom|material)|workbench\.reducedMotion)/;

const forcedColors = window.matchMedia('(forced-colors: active)');

/** The theme to show: Windows high contrast wins (unless turned off), else the chosen theme. */
export function effectiveThemeId(): string {
  if (forcedColors.matches && settings.get<boolean>('workbench.autoHighContrast') !== false) return 'high-contrast';
  return settings.get<string>('workbench.colorTheme') ?? FALLBACK_THEME;
}

export async function initAppearance(): Promise<void> {
  applyAppearance();
  await applyTheme(effectiveThemeId());
  settings.onChange((keys) => {
    if (keys.some((k) => APPEARANCE_KEYS.test(k))) applyAppearance();
    if (keys.includes('workbench.colorTheme') || keys.includes('workbench.autoHighContrast'))
      void applyTheme(effectiveThemeId());
  });
  // Windows high contrast turned on or off while running.
  forcedColors.addEventListener('change', () => void applyTheme(effectiveThemeId()));
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', applyAppearance);
}
