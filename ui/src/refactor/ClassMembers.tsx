/** The dialog of the class refactorings (ADR-024): the members to move,
 * and the new class's name, the new data member's or the base. Space
 * toggles a member, Enter previews, Escape cancels. */

import { createMemo, For, type JSX, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { tr } from '../i18n/i18n.ts';
import {
  type ClassSession,
  classSession,
  draftFor,
  MODE_TITLES,
  offered,
  projectBases,
  validateClassSpec,
} from './classes.ts';

export function ClassMembers(): JSX.Element {
  return <Show when={classSession()}>{(s) => <Dialog session={s()} />}</Show>;
}

function Dialog(props: { session: ClassSession }): JSX.Element {
  const d = props.session.description;
  const mode = props.session.mode;
  const [draft, setDraft] = createStore(draftFor(d, mode));
  const error = createMemo(() => validateClassSpec(d, draft));
  const named = mode === 'extractInterface' || mode === 'extractSuperclass' || mode === 'extractClass';
  let first: HTMLInputElement | undefined;
  const submit = () => {
    if (!error()) props.session.resolve({ ...draft, members: [...draft.members] });
  };
  const toggle = (i: number, on: boolean) =>
    setDraft('members', (ms) => (on ? [...ms.filter((x) => x !== i), i] : ms.filter((x) => x !== i)));
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') props.session.resolve(undefined);
    else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) submit();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => queueMicrotask(() => (named ? first?.select() : first?.focus())));
  const legend =
    mode === 'extractInterface'
      ? tr('Member functions the interface declares')
      : mode === 'pushDown'
        ? tr('Members that move to the derived classes')
        : tr('Members that move');
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the whole dialog
    <div class="sig-backdrop" onKeyDown={onKey}>
      <div class="sig-dialog" role="dialog" aria-modal="true" aria-label={tr(MODE_TITLES[mode])}>
        <div class="sig-head">
          <span class="sig-title">
            {tr(MODE_TITLES[mode])}: {d.qualifiedName}
          </span>
        </div>
        <Show when={named}>
          <label class="sig-field">
            <span>{mode === 'extractInterface' ? tr('Interface') : tr('Class')}</span>
            <input
              ref={(el) => {
                first = el;
              }}
              class="input"
              aria-label={tr('Class name')}
              value={draft.name}
              onInput={(e) => setDraft('name', e.currentTarget.value)}
              spellcheck={false}
            />
          </label>
        </Show>
        <Show when={mode === 'extractClass'}>
          <label class="sig-field">
            <span>{tr('Data member')}</span>
            <input
              class="input"
              aria-label={tr('Data member')}
              value={draft.field}
              onInput={(e) => setDraft('field', e.currentTarget.value)}
              spellcheck={false}
            />
          </label>
        </Show>
        <Show when={mode === 'pullUp' && projectBases(d).length > 1}>
          <label class="sig-field">
            <span>{tr('Base')}</span>
            <select
              class="input"
              aria-label={tr('Base')}
              value={draft.base}
              onChange={(e) => setDraft('base', e.currentTarget.value)}
            >
              <For each={projectBases(d)}>{(b) => <option value={b}>{b}</option>}</For>
            </select>
          </label>
        </Show>
        <fieldset class="sig-members">
          <legend>{legend}</legend>
          <For each={d.members}>
            {(m, i) => (
              <Show when={offered(m, mode)}>
                <label>
                  <input
                    ref={(el) => {
                      if (!named && !first) first = el;
                    }}
                    type="checkbox"
                    checked={draft.members.includes(i())}
                    onChange={(e) => toggle(i(), e.currentTarget.checked)}
                  />
                  <code>
                    {m.access} {m.virtual ? 'virtual ' : ''}
                    {m.signature}
                  </code>
                </label>
              </Show>
            )}
          </For>
        </fieldset>
        <div class="sig-error" role="status">
          {error() ?? ''}
        </div>
        <div class="sig-actions">
          <button type="button" class="btn-primary" onClick={submit} disabled={!!error()}>
            {tr('Preview')}
          </button>
          <button type="button" class="btn-ghost" onClick={() => props.session.resolve(undefined)}>
            {tr('Cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}
