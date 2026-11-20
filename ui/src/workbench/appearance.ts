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

export async function initAppearance(): Promise<void> {
  applyAppearance();
  await applyTheme(settings.get<string>('workbench.colorTheme') ?? FALLBACK_THEME);
  settings.onChange((keys) => {
    if (keys.some((k) => APPEARANCE_KEYS.test(k))) applyAppearance();
    if (keys.includes('workbench.colorTheme')) void applyTheme(settings.get<string>('workbench.colorTheme'));
  });
  window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', applyAppearance);
}
