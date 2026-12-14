/** Object/PE information (objdump/nm): headers, sections, imports, exports, symbols. */

import { createMemo, createSignal, For, type JSX, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { mark, tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { basename } from '../workspace/workspace.ts';
import { buildApi, type PeInfo } from './api.ts';
import { build } from './build.ts';

const [pe, setPe] = createStore<{ file: string | null; info: PeInfo | null; error: string | null; loading: boolean }>({
  file: null,
  info: null,
  error: null,
  loading: false,
});

export async function showPeInfo(file: string): Promise<void> {
  setPe({ file, loading: true, error: null });
  layoutActions.reveal('pe-info');
  try {
    setPe({ info: await buildApi.peInfo(file), loading: false });
  } catch (e) {
    setPe({ info: null, error: String(e), loading: false });
  }
}

type Tab = 'headers' | 'sections' | 'imports' | 'exports' | 'symbols';

export function PeInfoView(): JSX.Element {
  const [tab, setTab] = createSignal<Tab>('sections');
  const [filter, setFilter] = createSignal('');
  const outputs = createMemo(() => (build.info?.targets ?? []).filter((t) => t.output).map((t) => t.output as string));
  const match = (s: string) => s.toLowerCase().includes(filter().toLowerCase());
  const tabs: [Tab, string][] = [
    ['headers', mark('Headers')],
    ['sections', mark('Sections')],
    ['imports', mark('Imports')],
    ['exports', mark('Exports')],
    ['symbols', mark('Symbols')],
  ];
  return (
    <div class="pe-view">
      <div class="cv-toolbar">
        <span class="cv-title">
          {tr('Object info:')} <strong>{pe.file ? basename(pe.file) : tr('none')}</strong>
        </span>
        <Show when={outputs().length > 1}>
          <select
            class="select"
            value={pe.file ?? ''}
            onChange={(e) => void showPeInfo(e.currentTarget.value)}
            aria-label={tr('Built file')}
          >
            <For each={outputs()}>{(o) => <option value={o}>{basename(o)}</option>}</For>
          </select>
        </Show>
        <span class="bl-spacer" />
        <input
          class="input small"
          placeholder={tr('Filter')}
          value={filter()}
          onInput={(e) => setFilter(e.currentTarget.value)}
          aria-label={tr('Filter')}
        />
      </div>
      <div class="bl-tabs pe-tabs" role="tablist">
        <For each={tabs}>
          {([id, label]) => (
            <button
              type="button"
              role="tab"
              aria-selected={tab() === id}
              classList={{ active: tab() === id }}
              onClick={() => setTab(id)}
            >
              {tr(label)}
              <Show when={pe.info}>
                {(i) => (
                  <span class="muted">
                    {' '}
                    {id === 'sections'
                      ? i().sections.length
                      : id === 'imports'
                        ? i().imports.reduce((n, d) => n + d.functions.length, 0)
                        : id === 'exports'
                          ? i().exports.length
                          : id === 'symbols'
                            ? i().symbols.length
                            : ''}
                  </span>
                )}
              </Show>
            </button>
          )}
        </For>
      </div>
      <div class="pe-body panel-scroll">
        <Show when={pe.loading}>
          <p class="cv-note">
            <span class="spinner" /> {tr('Reading…')}
          </p>
        </Show>
        <Show when={pe.error}>
          <pre class="cv-error">{pe.error}</pre>
        </Show>
        <Show when={pe.info}>
          {(info) => (
            <>
              <Show when={tab() === 'headers'}>
                <table class="pe-table">
                  <tbody>
                    <For each={info().headers.filter(([k, v]) => match(k) || match(v))}>
                      {([k, v]) => (
                        <tr>
                          <th>{k}</th>
                          <td class="mono">{v}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
              <Show when={tab() === 'sections'}>
                <table class="pe-table">
                  <thead>
                    <tr>
                      <th>{tr('Name')}</th>
                      <th class="num">{tr('Size')}</th>
                      <th>{tr('VMA')}</th>
                      <th class="num">{tr('File offset')}</th>
                      <th>{tr('Flags')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={info().sections.filter((s) => match(s.name) || match(s.flags))}>
                      {(s) => (
                        <tr>
                          <td class="mono">{s.name}</td>
                          <td class="num mono">{s.size.toLocaleString()}</td>
                          <td class="mono">{s.vma}</td>
                          <td class="num mono">0x{s.fileOffset.toString(16)}</td>
                          <td class="muted small">{s.flags}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
              <Show when={tab() === 'imports'}>
                <For each={info().imports}>
                  {(d) => (
                    <Show when={match(d.dll) || d.functions.some(match)}>
                      <details open class="pe-dll">
                        <summary class="mono">
                          {d.dll} <span class="muted">({d.functions.length})</span>
                        </summary>
                        <ul class="pe-list mono">
                          <For each={d.functions.filter((f) => match(f) || match(d.dll))}>{(f) => <li>{f}</li>}</For>
                        </ul>
                      </details>
                    </Show>
                  )}
                </For>
              </Show>
              <Show when={tab() === 'exports'}>
                <Show when={info().exports.length} fallback={<p class="bl-empty">{tr('No exports.')}</p>}>
                  <ul class="pe-list mono">
                    <For each={info().exports.filter(match)}>{(e) => <li>{e}</li>}</For>
                  </ul>
                </Show>
              </Show>
              <Show when={tab() === 'symbols'}>
                <table class="pe-table">
                  <tbody>
                    <For
                      each={info()
                        .symbols.filter((s) => match(s.name))
                        .slice(0, 2000)}
                    >
                      {(s) => (
                        <tr>
                          <td class="mono">{s.address}</td>
                          <td class="mono">{s.kind}</td>
                          <td class="mono">{s.name}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Show>
            </>
          )}
        </Show>
      </div>
    </div>
  );
}
