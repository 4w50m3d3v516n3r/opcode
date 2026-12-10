/** The Replace Literal with Constant dialog (ADR-025): the name, the form
 * and which literals change. Enter previews, Escape cancels. */
import { createMemo, For, type JSX, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import {
  type ConstantForm,
  type ConstantScope,
  type ConstantSession,
  type ConstantSpec,
  constantSession,
  defaultConstantName,
  formsFor,
  validateConstant,
} from './constant.ts';

export function IntroduceConstant(): JSX.Element {
  return <Show when={constantSession()}>{(s) => <Dialog session={s()} />}</Show>;
}

const SCOPES: [ConstantScope, string][] = [
  ['this', 'This literal'],
  ['function', 'Every equal literal in the function'],
  ['file', 'Every equal literal in the file'],
];

function Dialog(props: { session: ConstantSession }): JSX.Element {
  const forms = formsFor(props.session.path);
  const [spec, setSpec] = createStore<ConstantSpec>({
    name: defaultConstantName(props.session.path),
    form: forms[0] as ConstantForm,
    scope: 'file',
  });
  const error = createMemo(() => validateConstant(spec));
  let first!: HTMLInputElement;
  const submit = () => {
    if (!error()) props.session.resolve({ ...spec });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') props.session.resolve(undefined);
    else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) submit();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => queueMicrotask(() => first?.select()));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the whole dialog
    <div class="sig-backdrop" onKeyDown={onKey}>
      <div class="sig-dialog" role="dialog" aria-modal="true" aria-label="Replace Literal with Constant">
        <div class="sig-head">
          <span class="sig-title">Replace Literal with Constant: {props.session.literal}</span>
        </div>
        <label class="sig-field">
          <span>Name</span>
          <input
            ref={first}
            class="input"
            aria-label="Name"
            value={spec.name}
            onInput={(e) => setSpec('name', e.currentTarget.value)}
            spellcheck={false}
          />
        </label>
        <label class="sig-field">
          <span>Form</span>
          <select
            class="input"
            aria-label="Form"
            value={spec.form}
            onChange={(e) => setSpec('form', e.currentTarget.value as ConstantForm)}
          >
            <For each={forms}>{(f) => <option value={f}>{f === 'define' ? '#define' : f}</option>}</For>
          </select>
        </label>
        <fieldset class="sig-members">
          <legend>Replace</legend>
          <For each={SCOPES}>
            {([value, label]) => (
              <label>
                <input
                  type="radio"
                  name="constant-scope"
                  checked={spec.scope === value}
                  onChange={() => setSpec('scope', value)}
                />
                {label}
              </label>
            )}
          </For>
        </fieldset>
        <div class="sig-error" role="status">
          {error() ?? ''}
        </div>
        <div class="sig-actions">
          <button type="button" class="btn-primary" onClick={submit} disabled={!!error()}>
            Preview
          </button>
          <button type="button" class="btn-ghost" onClick={() => props.session.resolve(undefined)}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
