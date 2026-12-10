/** The Introduce Parameter Object dialog (ADR-023): the parameters that go
 * into a new struct, its name and the new parameter's name. Keyboard: Tab
 * between fields, Space ticks a parameter, Enter previews, Escape cancels. */
import { createMemo, For, type JSX, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import {
  type ObjectDraft,
  type ObjectSession,
  objectDraftOf,
  objectPreview,
  objectSpec,
  parameterObjectSession,
  validateObject,
} from './signature.ts';

export function ParameterObject(): JSX.Element {
  return <Show when={parameterObjectSession()}>{(s) => <Dialog session={s()} />}</Show>;
}

function Dialog(props: { session: ObjectSession }): JSX.Element {
  const d = props.session.description;
  const [draft, setDraft] = createStore<ObjectDraft>(objectDraftOf(d));
  const error = createMemo(() => validateObject(d, draft));
  const preview = createMemo(() => objectPreview(d, draft));
  let first!: HTMLInputElement;

  const submit = () => {
    if (!error()) props.session.resolve(objectSpec(draft));
  };
  const cancel = () => props.session.resolve(undefined);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') cancel();
    else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) submit();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => queueMicrotask(() => first?.focus()));

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the whole dialog
    <div class="sig-backdrop" onKeyDown={onKey}>
      <div class="sig-dialog" role="dialog" aria-modal="true" aria-label="Introduce Parameter Object">
        <div class="sig-head">
          <span class="sig-title">Introduce Parameter Object: {d.qualifiedName}</span>
          <span class="sig-meta">
            {d.calls} call{d.calls === 1 ? '' : 's'} found
          </span>
        </div>
        <fieldset class="sig-members">
          <legend>Parameters that go into the struct</legend>
          <For each={d.parameters}>
            {(p, i) => (
              <label>
                <input
                  ref={(el) => {
                    if (i() === 0) first = el;
                  }}
                  type="checkbox"
                  checked={draft.members[i()]}
                  disabled={!p.name}
                  onChange={(e) => setDraft('members', i(), e.currentTarget.checked)}
                />
                <code>
                  {p.type} {p.name}
                  {p.default ? ` = ${p.default}` : ''}
                </code>
              </label>
            )}
          </For>
        </fieldset>
        <label class="sig-field">
          <span>Struct name</span>
          <input
            class="input"
            aria-label="Struct name"
            value={draft.type}
            onInput={(e) => setDraft('type', e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <label class="sig-field">
          <span>Parameter name</span>
          <input
            class="input"
            aria-label="Parameter name"
            value={draft.name}
            onInput={(e) => setDraft('name', e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <output class="sig-preview" aria-label="New struct and signature">
          {preview().struct}
          {'\n'}
          {preview().signature}
        </output>
        <div class="sig-error" role="status">
          {error() ?? ''}
        </div>
        <div class="sig-actions">
          <button type="button" class="btn-primary" onClick={submit} disabled={!!error()}>
            Preview
          </button>
          <button type="button" class="btn-ghost" onClick={cancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
