/** The Encapsulate Field dialog (ADR-024): the getter's, the setter's (empty:
 * none) and the field's names. Tab between fields, Enter previews, Escape
 * cancels. */

import { createMemo, type JSX, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { tr } from '../i18n/i18n.ts';
import { type FieldNames, type FieldSession, fieldNamesOf, fieldSession, validateFieldNames } from './field.ts';

export function EncapsulateField(): JSX.Element {
  return <Show when={fieldSession()}>{(s) => <Dialog session={s()} />}</Show>;
}

function Dialog(props: { session: FieldSession }): JSX.Element {
  const [names, setNames] = createStore<FieldNames>(fieldNamesOf(props.session.name));
  const error = createMemo(() => validateFieldNames(names));
  let first!: HTMLInputElement;
  const submit = () => {
    if (!error()) props.session.resolve({ ...names });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') props.session.resolve(undefined);
    else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) submit();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => queueMicrotask(() => first?.select()));
  const field = (label: string, key: keyof FieldNames, ref?: (el: HTMLInputElement) => void) => (
    <label class="sig-field">
      <span>{label}</span>
      <input
        ref={ref}
        class="input"
        aria-label={label}
        value={names[key]}
        onInput={(e) => setNames(key, e.currentTarget.value)}
        spellcheck={false}
      />
    </label>
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the whole dialog
    <div class="sig-backdrop" onKeyDown={onKey}>
      <div class="sig-dialog" role="dialog" aria-modal="true" aria-label={tr('Encapsulate Field')}>
        <div class="sig-head">
          <span class="sig-title">
            {tr('Encapsulate Field')}: {props.session.name}
          </span>
        </div>
        {field(tr('Getter'), 'getter', (el) => {
          first = el;
        })}
        {field(tr('Setter (empty: none)'), 'setter')}
        {field(tr('Field'), 'field')}
        <output class="sig-preview" aria-label={tr('Accessors')}>
          {`${names.getter.trim()}() const${names.setter.trim() ? `, ${names.setter.trim()}(value)` : ''}; private ${names.field.trim()}`}
        </output>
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
