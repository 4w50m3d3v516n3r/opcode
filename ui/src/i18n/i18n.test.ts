import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { formatKey } from '../core/keybindings.ts';
import { de } from './de.ts';
import { languageFor, setLanguage, tr, trn } from './i18n.ts';
import { scan } from './texts.ts';

// What the menus ask for their state; without a window there is none.
vi.mock('../build/build.ts', () => ({ build: {}, currentProfile: () => null }));
vi.mock('../debug/session.ts', () => ({ debug: {}, isActive: () => false }));
vi.mock('../editor/editorHost.ts', () => ({ activeDoc: () => null }));

const { texts, problems } = scan(process.cwd());
const values = (s: string) => (s.match(/\{\d\}/g) ?? []).sort().join();

describe('the German interface', () => {
  it('finds the texts', () => expect(texts.length).toBeGreaterThan(1500));

  it('has every visible text in tr()', () => expect(problems).toEqual([]));

  it('translates every text', () => {
    expect(texts.filter((t) => !(t.text in de)).map((t) => `${t.at}: ${t.text}`)).toEqual([]);
  });

  it('has no text that is gone from the code', () => {
    const used = new Set(texts.map((t) => t.text));
    expect(Object.keys(de).filter((k) => !used.has(k))).toEqual([]);
  });

  it('keeps the values, the line breaks and the access keys', () => {
    const key = (s: string) => /&[^&\s]/.test(s.replaceAll('&&', ''));
    const wrong = Object.entries(de).filter(
      ([en, text]) =>
        !text ||
        values(en) !== values(text) ||
        en.endsWith('\n') !== text.endsWith('\n') ||
        (/^[^.]{0,60}$/.test(en) && key(text) && !key(en)),
    );
    expect(wrong).toEqual([]);
  });
});

describe('tr', () => {
  afterEach(() => setLanguage('en'));

  it('follows the language, and falls back to English', async () => {
    expect(tr('Save All')).toBe('Save All');
    await setLanguage('de');
    expect(tr('Save All')).toBe('Alles speichern');
    expect(tr('something new: {0}', 'x')).toBe('something new: x');
  });

  it('fills in the values as they are', async () => {
    await setLanguage('de');
    expect(tr('Could not save {0}', '$& {1}')).toBe('$& {1} konnte nicht gespeichert werden');
    expect(trn(1, '{0} file changed', '{0} files changed')).toBe('1 Datei geändert');
    expect(trn(3, 'Failed with {0} error ({1})', 'Failed with {0} errors ({1})', '2 s')).toBe(
      'Fehlgeschlagen mit 3 Fehlern (2 s)',
    );
  });

  it('names keys as the keyboard does', async () => {
    await setLanguage('de');
    expect(formatKey('ctrl+shift+b')).toBe('Strg+Umschalt+B');
    expect(formatKey('ctrl+delete')).toBe('Strg+Entf');
  });

  it('takes the language of Windows unless one is set', () => {
    expect(languageFor('system', 'de-AT')).toBe('de');
    expect(languageFor('system', 'fr-FR')).toBe('en');
    expect(languageFor('en', 'de-DE')).toBe('en');
    expect(languageFor('de', 'en-US')).toBe('de');
  });
});

describe('the German access keys', () => {
  let menus: typeof import('../workbench/menus.ts');
  beforeAll(async () => {
    menus = await import('../workbench/menus.ts');
  });

  it('are there once per menu', async () => {
    await setLanguage('de');
    const twice: string[] = [];
    const check = (where: string, items: import('../workbench/menus.ts').MenuItem[]) => {
      const seen = new Map<string, string>();
      for (const it of items) {
        if (it.kind === 'separator') continue;
        const key = menus.mnemonicOf(it.label);
        if (key && seen.has(key)) twice.push(`${where}: ${seen.get(key)} / ${it.label}`);
        if (key) seen.set(key, it.label);
        if (it.kind === 'submenu') check(`${where} > ${menus.plainLabel(it.label)}`, it.items());
      }
    };
    check(
      'menu bar',
      menus.MENUS.map((m) => ({ kind: 'submenu', label: tr(m.label), items: m.items })),
    );
    await setLanguage('en');
    expect(twice).toEqual([]);
  });
});
