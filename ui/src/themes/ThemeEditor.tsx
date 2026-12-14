/** Live theme editor (spec section 13): change a token and see it everywhere
 *  at once; export the result as a theme plugin. */

import { THEME_TOKENS, type ThemeFile, type ThemeToken } from '@opcode/api/theme-tokens';
import { createSignal, For, type JSX, Show } from 'solid-js';
import { createStore, unwrap } from 'solid-js/store';
import { contrast } from '../core/color.ts';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { appPaths } from '../core/paths.ts';
import { settings } from '../core/settings.ts';
import { applyTheme, applyThemeFile, currentTheme, currentThemeFile } from '../core/theme.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { effectiveThemeId } from '../workbench/appearance.ts';
import { slug } from './convert.ts';

const GROUPS: [string, RegExp][] = [
  [mark('Surfaces'), /^(window|chrome|surface|border|focus|shadow|scrollbar)\./],
  [mark('Text'), /^text\./],
  [mark('Accent'), /^accent\./],
  [mark('Diagnostics'), /^diag\./],
  [mark('Syntax'), /^syntax\./],
  [mark('Assembly'), /^asm\./],
];

/** Tokens drawn on the editor/panel surfaces, which must meet WCAG AA. */
const NEEDS_AA = /^(text\.(primary|secondary|muted)|syntax\.|asm\.|diag\.|accent\.text)/;

const [draft, setDraft] = createStore<{ file: ThemeFile | null }>({ file: null });

/** Open the editor on a theme (an imported one, or a copy of the current one). */
export function editTheme(file: ThemeFile): void {
  setDraft('file', structuredClone(file));
  preview();
}

function preview(): void {
  const f = draft.file;
  if (f) applyThemeFile({ id: 'theme-editor', label: f.name, kind: f.kind, path: '', pluginId: '' }, unwrap(f));
}

const hex6 = (v: string) => (/^#[0-9a-fA-F]{6}/.test(v) ? v.slice(0, 7) : '#000000');

async function exportPlugin(): Promise<void> {
  const f = draft.file;
  if (!f) return;
  const id = `theme-${slug(f.name)}`;
  const dir = `${appPaths().userPlugins}\\${id}`;
  const manifest = {
    id,
    name: f.name,
    description: tr("{0}, made with Opcode's theme editor.", f.name),
    version: '1.0.0',
    publisher: 'you',
    engine: '^1.0.0',
    contributes: { themes: [{ id, label: f.name, kind: f.kind, path: 'theme.json' }] },
  };
  try {
    await ipc.fsCreate(dir, true).catch(() => {});
    await ipc.fsWrite(`${dir}\\theme.json`, `${JSON.stringify(unwrap(f), null, 2)}\n`, 'utf8');
    await ipc.fsWrite(`${dir}\\plugin.json`, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await ipc.pluginsRescan();
    await settings.set('workbench.colorTheme', id);
    notify({
      message: tr('Saved theme "{0}"', f.name),
      detail: tr('As the plugin {0} in {1}.', id, dir),
      severity: 'success',
    });
  } catch (e) {
    notify({ message: tr('Could not save the theme'), detail: String(e), severity: 'error' });
  }
}

export function ThemeEditor(): JSX.Element {
  if (!draft.file) {
    const cur = currentThemeFile();
    if (cur) setDraft('file', { ...structuredClone(cur), name: `${cur.name} (edited)` });
  }
  const [filter, setFilter] = createSignal('');
  const set = (k: ThemeToken, v: string) => {
    setDraft('file', 'tokens', k, v);
    preview();
  };
  const bg = (k: ThemeToken) => (/^(syntax|asm)\./.test(k) ? 'surface.0' : 'surface.1');
  const ratio = (k: ThemeToken) => {
    const t = draft.file?.tokens;
    const fg = t?.[k];
    const b = t?.[bg(k)];
    return fg && b ? contrast(fg, b) : null;
  };
  return (
    <div class="setup panel-scroll theme-editor">
      <div class="setup-inner">
        <header class="setup-header">
          <div>
            <h1>{tr('Theme Editor')}</h1>
            <p class="muted">
              {tr(
                'Changes apply everywhere as you make them. Export saves the theme as a plugin you can share. Started from: {0}.',
                currentTheme()?.label ?? tr('the current theme'),
              )}
            </p>
          </div>
        </header>
        <Show when={draft.file}>
          {(f) => (
            <>
              <section class="setup-card">
                <div class="row-gap">
                  <label class="field">
                    <span>{tr('Name')}</span>
                    <input
                      class="input"
                      value={f().name}
                      onInput={(e) => setDraft('file', 'name', e.currentTarget.value)}
                      data-field="theme-name"
                    />
                  </label>
                  <label class="field">
                    <span>{tr('Kind')}</span>
                    <select
                      class="select"
                      value={f().kind}
                      onChange={(e) => {
                        setDraft('file', 'kind', e.currentTarget.value as ThemeFile['kind']);
                        preview();
                      }}
                    >
                      <option value="dark">{tr('dark')}</option>
                      <option value="light">{tr('light')}</option>
                      <option value="high-contrast">{tr('high contrast')}</option>
                    </select>
                  </label>
                  <label class="field">
                    <span>{tr('Filter')}</span>
                    <input class="input" value={filter()} onInput={(e) => setFilter(e.currentTarget.value)} />
                  </label>
                </div>
                <div class="row-gap np-actions">
                  <span class="bl-spacer" />
                  <button type="button" class="btn-ghost" onClick={() => void applyTheme(effectiveThemeId())}>
                    {tr('Revert preview')}
                  </button>
                  <button
                    type="button"
                    class="btn-primary"
                    onClick={() => void exportPlugin()}
                    data-action="export-theme"
                  >
                    {tr('Export as theme plugin')}
                  </button>
                </div>
              </section>
              <For each={GROUPS}>
                {([title, re]) => (
                  <section class="setup-card">
                    <h2>{tr(title)}</h2>
                    <div class="te-grid">
                      <For each={THEME_TOKENS.filter((k) => re.test(k) && k.includes(filter().trim().toLowerCase()))}>
                        {(k) => (
                          <div class="te-row" data-token={k}>
                            <input
                              type="color"
                              aria-label={tr('{0} colour', k)}
                              value={hex6(f().tokens[k] ?? '')}
                              onInput={(e) => {
                                const old = f().tokens[k] ?? '';
                                const alpha = old.length === 9 ? old.slice(7) : '';
                                set(k, e.currentTarget.value + alpha);
                              }}
                            />
                            <code class="te-name">{k}</code>
                            <input
                              class="input te-hex"
                              aria-label={tr('{0} value', k)}
                              value={f().tokens[k] ?? ''}
                              spellcheck={false}
                              onChange={(e) => {
                                const v = e.currentTarget.value.trim();
                                if (/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(v)) set(k, v.toLowerCase());
                                else e.currentTarget.value = f().tokens[k] ?? '';
                              }}
                            />
                            <Show when={NEEDS_AA.test(k) && ratio(k)}>
                              {(r) => (
                                <span
                                  class={`pill ${r() >= 4.5 ? 'ok' : 'warn'}`}
                                  title={tr('Contrast on {0}: {1}:1 (WCAG AA needs 4.5)', bg(k), r().toFixed(2))}
                                >
                                  {r().toFixed(1)}
                                </span>
                              )}
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </section>
                )}
              </For>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}
