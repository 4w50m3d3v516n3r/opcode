/**
 * The language of the interface. The English text in the code is the key:
 *
 *   tr('Save All')                      → 'Alles speichern'
 *   tr('Could not save {0}', path)      values by number, in any order
 *   trn(n, '{0} file', '{0} files')     one or more
 *   trx('Try {0} live', <code>…</code>) elements in a sentence (JSX)
 *   mark('Surfaces')                    in a table filled at import: tr() where it shows
 *
 * All of these read a signal, so a change of `ui.language` shows at once where
 * they are called from JSX. Not translated: log lines, what compilers, GDB and
 * the core report, and text that goes into files or to Claude.
 * i18n.test.ts fails for a text without its German version.
 */
import { createSignal, type JSX } from 'solid-js';

export type Language = 'en' | 'de';

const [current, setCurrent] = createSignal<{ language: Language; texts: Readonly<Record<string, string>> }>({
  language: 'en',
  texts: {},
});

export const language = (): Language => current().language;

/** The language for a value of the setting `ui.language`; 'system' is that of Windows. */
export function languageFor(setting: unknown, system: string = navigator.language): Language {
  if (setting === 'de' || setting === 'en') return setting;
  return /^de\b/i.test(system) ? 'de' : 'en';
}

export async function setLanguage(lang: Language): Promise<void> {
  // Loaded when it is used: English needs no dictionary.
  const texts = lang === 'de' ? (await import('./de.ts')).de : {};
  setCurrent({ language: lang, texts });
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
}

type Value = string | number | null | undefined;

const fill = (text: string, values: readonly Value[]) =>
  values.length
    ? text.replace(/\{(\d)\}/g, (m, i) => (Number(i) < values.length ? String(values[Number(i)]) : m))
    : text;

export function tr(text: string, ...values: Value[]): string {
  return fill(current().texts[text] ?? text, values);
}

/** Both forms can use the count, {0}; more values follow from {1}. */
export function trn(count: number, one: string, other: string, ...values: Value[]): string {
  return tr(count === 1 ? one : other, count, ...values);
}

export function trx(text: string, ...parts: JSX.Element[]): JSX.Element {
  return tr(text)
    .split(/(\{\d\})/)
    .map((s) => (/^\{\d\}$/.test(s) ? parts[Number(s[1])] : s));
}

export const mark = (text: string): string => text;
