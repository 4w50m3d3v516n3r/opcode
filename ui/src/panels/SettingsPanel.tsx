import type { SettingSchema } from '@opcode/api';
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from 'solid-js';
import { fuzzyMatch } from '../core/fuzzy.ts';
import { sectionOf, titleOf } from '../core/settingNames.ts';
import { settings } from '../core/settings.ts';
import { mark, tr } from '../i18n/i18n.ts';

/** Names for values that say little by themselves. */
const VALUE_NAMES: Record<string, Record<string, string>> = {
  'ui.language': { system: mark('Like Windows'), en: 'English', de: 'Deutsch' },
};

function Control(props: { key: string; schema: SettingSchema; onError: (e: string | null) => void }): JSX.Element {
  const value = () => settings.state.values[props.key];
  const commit = async (v: unknown) => {
    try {
      await settings.set(props.key, v);
      props.onError(null);
    } catch (e) {
      props.onError(String(e));
    }
  };
  const id = `setting-${props.key}`;
  return (
    <Switch fallback={<code class="setting-json">{JSON.stringify(value())}</code>}>
      <Match when={props.schema.enum}>
        <select id={id} class="select" value={String(value())} onChange={(e) => commit(e.currentTarget.value)}>
          <For each={props.schema.enum as unknown[]}>
            {(o) => <option value={String(o)}>{tr(VALUE_NAMES[props.key]?.[String(o)] ?? String(o))}</option>}
          </For>
        </select>
      </Match>
      <Match when={props.schema.type === 'boolean'}>
        <label class="toggle">
          <input id={id} type="checkbox" checked={!!value()} onChange={(e) => commit(e.currentTarget.checked)} />
          <span class="toggle-track" />
        </label>
      </Match>
      <Match when={props.schema.type === 'number' || props.schema.type === 'integer'}>
        <input
          id={id}
          class="input input-number"
          type="number"
          min={props.schema.minimum}
          max={props.schema.maximum}
          value={String(value())}
          onChange={(e) => commit(Number(e.currentTarget.value))}
        />
      </Match>
      <Match when={props.schema.type === 'string'}>
        <input
          id={id}
          class="input"
          type="text"
          value={String(value() ?? '')}
          spellcheck={false}
          onChange={(e) => commit(e.currentTarget.value)}
        />
      </Match>
    </Switch>
  );
}

export function SettingsPanel(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [errors, setErrors] = createSignal<Record<string, string>>({});

  const groups = createMemo(() => {
    const q = query().trim();
    // The English texts too: people look for what they read in English help.
    const texts = (key: string, s: SettingSchema) => [titleOf(key), s.description ?? ''];
    const entries = Object.entries(settings.state.schema).filter(
      ([key, s]) =>
        !s['x-hidden'] &&
        (!q ||
          fuzzyMatch(
            q,
            `${key} ${texts(key, s)
              .map((t) => tr(t))
              .join(' ')}`,
          ) ||
          fuzzyMatch(q, `${key} ${texts(key, s).join(' ')}`)),
    );
    const map = new Map<string, [string, SettingSchema][]>();
    for (const e of entries.sort(([a], [b]) => a.localeCompare(b))) {
      const sec = sectionOf(e[0]);
      map.set(sec, [...(map.get(sec) ?? []), e]);
    }
    return [...map.entries()];
  });

  const isModified = (key: string, s: SettingSchema) =>
    JSON.stringify(settings.state.values[key]) !== JSON.stringify(s.default);

  return (
    <div class="settings-panel panel-scroll">
      <div class="settings-inner">
        <input
          class="input settings-search"
          type="search"
          placeholder={tr('Search settings')}
          aria-label={tr('Search settings')}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
        <Show when={settings.state.diagnostics.length}>
          <div class="settings-diag" role="alert">
            <strong>{tr('Some settings in settings.json were ignored:')}</strong>
            <ul>
              <For each={settings.state.diagnostics}>
                {(d) => (
                  <li>
                    <code>{d.key ?? 'settings.json'}</code> {d.message}
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Show>
        <For each={groups()}>
          {([section, items]) => (
            <section class="settings-section">
              <h2>{tr(section)}</h2>
              <For each={items}>
                {([key, schema]) => (
                  <div class="setting" classList={{ modified: isModified(key, schema) }}>
                    <div class="setting-text">
                      <label class="setting-title" for={`setting-${key}`}>
                        <span class="setting-section">{tr(sectionOf(key))}: </span>
                        {tr(titleOf(key))}
                      </label>
                      <Show when={schema.description}>
                        <p class="setting-desc">{tr(schema.description ?? '')}</p>
                      </Show>
                      <code class="setting-key">{key}</code>
                      <Show when={errors()[key]}>
                        <p class="setting-error">{errors()[key]}</p>
                      </Show>
                    </div>
                    <div class="setting-control">
                      <Control
                        key={key}
                        schema={schema}
                        onError={(e) => setErrors((all) => ({ ...all, [key]: e ?? '' }))}
                      />
                      <Show when={isModified(key, schema)}>
                        <button type="button" class="btn-link" onClick={() => settings.set(key, undefined)}>
                          {tr('Reset')}
                        </button>
                      </Show>
                    </div>
                  </div>
                )}
              </For>
            </section>
          )}
        </For>
      </div>
    </div>
  );
}
