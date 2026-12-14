/** The Change Signature dialog (ADR-023): parameters (name, type, default,
 * a new one's value at the calls), the return type and the qualifiers.
 * Keyboard: Tab between fields, Alt+Up/Down moves the current parameter,
 * Alt+A adds, Alt+R removes, Enter previews, Escape cancels. */

import { createMemo, createSignal, For, type JSX, onMount, Show } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { tr, trn } from '../i18n/i18n.ts';
import {
  type Draft,
  draftOf,
  preview,
  type Row,
  type SignatureSession,
  signatureSession,
  specOf,
  validate,
} from './signature.ts';

export function ChangeSignature(): JSX.Element {
  return <Show when={signatureSession()}>{(s) => <Dialog session={s()} />}</Show>;
}

function Dialog(props: { session: SignatureSession }): JSX.Element {
  const d = props.session.description;
  const cxx = d.language === 'c++';
  const [draft, setDraft] = createStore<Draft>(draftOf(d));
  const [current, setCurrent] = createSignal(0);
  const error = createMemo(() => validate(d, draft));
  let table!: HTMLTableSectionElement;
  let returnType!: HTMLInputElement;

  const focusRow = (k: number) =>
    queueMicrotask(() => table.querySelector<HTMLInputElement>(`[data-row="${k}"] input`)?.focus());
  const move = (delta: number) => {
    const k = current();
    const to = k + delta;
    if (to < 0 || to >= draft.rows.length) return;
    setDraft(
      'rows',
      produce((rows) => {
        const [r] = rows.splice(k, 1);
        if (r) rows.splice(to, 0, r);
      }),
    );
    setCurrent(to);
    focusRow(to);
  };
  const add = () => {
    const at = draft.rows.length;
    setDraft('rows', at, { name: '', type: 'int', def: '', value: 'default', literal: '' } satisfies Row);
    setCurrent(at);
    focusRow(at);
  };
  const remove = () => {
    const k = current();
    if (k >= draft.rows.length) return;
    setDraft('rows', (rows) => rows.filter((_, i) => i !== k));
    const next = Math.min(k, draft.rows.length - 1);
    setCurrent(Math.max(0, next));
    if (next >= 0) focusRow(next);
    else returnType.focus();
  };
  const submit = () => {
    if (!error()) props.session.resolve(specOf(d, draft));
  };
  const cancel = () => props.session.resolve(undefined);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') cancel();
    else if (e.key === 'Enter' && !(e.target instanceof HTMLSelectElement) && !(e.target instanceof HTMLButtonElement))
      submit();
    else if (e.altKey && e.key === 'ArrowUp') move(-1);
    else if (e.altKey && e.key === 'ArrowDown') move(1);
    else if (e.altKey && (e.key === 'a' || e.key === 'A')) add();
    else if (e.altKey && (e.key === 'r' || e.key === 'R')) remove();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  onMount(() => (draft.rows.length ? focusRow(0) : returnType.focus()));

  const hierarchy = d.functions.length > 1 ? `${tr('{0} functions in the hierarchy', d.functions.length)}, ` : '';
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the whole dialog
    <div class="sig-backdrop" onKeyDown={onKey}>
      <div class="sig-dialog" role="dialog" aria-modal="true" aria-label={tr('Change Signature')}>
        <div class="sig-head">
          <span class="sig-title">
            {tr('Change Signature')}: {d.qualifiedName}
          </span>
          <span class="sig-meta">
            {hierarchy}
            {trn(d.calls, '{0} call found', '{0} calls found')}
          </span>
        </div>
        <label class="sig-field">
          <span>{tr('Return type')}</span>
          <input
            ref={returnType}
            class="input"
            aria-label={tr('Return type')}
            value={draft.returnType}
            onInput={(e) => setDraft('returnType', e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <table class="sig-table">
          <thead>
            <tr>
              <th>{tr('Name')}</th>
              <th>{tr('Type')}</th>
              <Show when={cxx}>
                <th>{tr('Default')}</th>
              </Show>
              <th>{tr('Value at calls')}</th>
            </tr>
          </thead>
          <tbody ref={table}>
            <For each={draft.rows}>
              {(row, i) => (
                <tr data-row={i()} classList={{ current: i() === current() }} onFocusIn={() => setCurrent(i())}>
                  <td>
                    <input
                      class="input"
                      aria-label={tr('Name of parameter {0}', i() + 1)}
                      value={row.name}
                      onInput={(e) => setDraft('rows', i(), 'name', e.currentTarget.value)}
                      spellcheck={false}
                    />
                  </td>
                  <td>
                    <input
                      class="input"
                      aria-label={tr('Type of parameter {0}', i() + 1)}
                      value={row.type}
                      onInput={(e) => setDraft('rows', i(), 'type', e.currentTarget.value)}
                      spellcheck={false}
                    />
                  </td>
                  <Show when={cxx}>
                    <td>
                      <input
                        class="input"
                        aria-label={tr('Default of parameter {0}', i() + 1)}
                        value={row.def}
                        onInput={(e) => setDraft('rows', i(), 'def', e.currentTarget.value)}
                        spellcheck={false}
                      />
                    </td>
                  </Show>
                  <td>
                    <Show when={row.from === undefined} fallback={<span class="sig-kept">{tr('as passed now')}</span>}>
                      <div class="sig-value">
                        <select
                          class="input"
                          aria-label={tr('Value of parameter {0} at the calls', i() + 1)}
                          value={row.value}
                          onChange={(e) => setDraft('rows', i(), 'value', e.currentTarget.value as Row['value'])}
                        >
                          <Show when={cxx}>
                            <option value="default">{tr('its default')}</option>
                          </Show>
                          <option value="literal">{tr('this value:')}</option>
                          <option value="todo">{tr('a TODO marker')}</option>
                        </select>
                        <Show when={row.value === 'literal'}>
                          <input
                            class="input"
                            aria-label={tr('Value of parameter {0}', i() + 1)}
                            value={row.literal}
                            onInput={(e) => setDraft('rows', i(), 'literal', e.currentTarget.value)}
                            spellcheck={false}
                          />
                        </Show>
                      </div>
                    </Show>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <div class="sig-rowbuttons">
          <button type="button" class="btn-ghost" onClick={add} title="Alt+A">
            {tr('Add')}
          </button>
          <button type="button" class="btn-ghost" onClick={remove} disabled={!draft.rows.length} title="Alt+R">
            {tr('Remove')}
          </button>
          <button
            type="button"
            class="btn-ghost"
            onClick={() => move(-1)}
            disabled={current() === 0}
            title={tr('Alt+Up')}
          >
            {tr('Up')}
          </button>
          <button
            type="button"
            class="btn-ghost"
            onClick={() => move(1)}
            disabled={current() >= draft.rows.length - 1}
            title={tr('Alt+Down')}
          >
            {tr('Down')}
          </button>
        </div>
        <div class="sig-checks">
          <Show when={d.member}>
            <label>
              <input
                type="checkbox"
                checked={draft.isConst}
                onChange={(e) => setDraft('isConst', e.currentTarget.checked)}
              />
              const
            </label>
          </Show>
          <Show when={cxx}>
            <label>
              <input
                type="checkbox"
                checked={draft.isNoexcept}
                onChange={(e) => setDraft('isNoexcept', e.currentTarget.checked)}
              />
              noexcept
            </label>
          </Show>
          <label>
            <input
              type="checkbox"
              checked={draft.nodiscard}
              onChange={(e) => setDraft('nodiscard', e.currentTarget.checked)}
            />
            [[nodiscard]]
          </label>
        </div>
        <output class="sig-preview" aria-label={tr('New signature')}>
          {preview(d, draft)}
        </output>
        <div class="sig-error" role="status">
          {error() ?? ''}
        </div>
        <div class="sig-actions">
          <button type="button" class="btn-primary" onClick={submit} disabled={!!error()}>
            {tr('Preview')}
          </button>
          <button type="button" class="btn-ghost" onClick={cancel}>
            {tr('Cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
