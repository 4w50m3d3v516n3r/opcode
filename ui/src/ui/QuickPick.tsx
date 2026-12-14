import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from 'solid-js';
import { fuzzyFilter } from '../core/fuzzy.ts';
import { tr } from '../i18n/i18n.ts';
import { paletteSession, type QuickPickItem, type QuickPickSession } from '../workbench/palette.ts';

function Highlighted(props: { text: string; positions: number[]; offset: number }): JSX.Element {
  const parts = createMemo(() => {
    const set = new Set(props.positions.map((p) => p - props.offset).filter((p) => p >= 0 && p < props.text.length));
    const out: { s: string; hit: boolean }[] = [];
    for (let i = 0; i < props.text.length; i++) {
      const hit = set.has(i);
      const last = out.at(-1);
      if (last && last.hit === hit) last.s += props.text[i];
      else out.push({ s: props.text[i] as string, hit });
    }
    return out;
  });
  return <For each={parts()}>{(p) => (p.hit ? <mark>{p.s}</mark> : p.s)}</For>;
}

function itemText(i: QuickPickItem): string {
  return i.prefix ? `${i.prefix}: ${i.label}` : i.label;
}

function Palette(props: { session: QuickPickSession }): JSX.Element {
  const [query, setQuery] = createSignal(props.session.input?.value ?? '');
  const [index, setIndex] = createSignal(0);
  let input!: HTMLInputElement;
  let list!: HTMLDivElement;

  // Rendering is capped; ranking still considers every item.
  const results = createMemo(() => fuzzyFilter(props.session.items, query(), itemText).slice(0, 200));
  const inputError = createMemo(() => props.session.input?.validate?.(query()) ?? null);

  // Start on the requested active item (e.g. current theme).
  const initial = props.session.items.findIndex((i) => i.id === props.session.activeId);
  setIndex(Math.max(0, initial));

  createEffect(on(query, () => setIndex(0), { defer: true }));
  createEffect(
    on([index, results], ([i, r]) => {
      props.session.onActive?.(r[i]?.item);
      list?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: 'nearest' });
    }),
  );

  const move = (d: number) => {
    const n = results().length;
    if (n) setIndex((i) => (i + d + n) % n);
  };

  const onKey = (e: KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown':
        move(1);
        break;
      case 'ArrowUp':
        move(-1);
        break;
      case 'PageDown':
        move(8);
        break;
      case 'PageUp':
        move(-8);
        break;
      case 'Enter':
        if (props.session.input) {
          if (!inputError()) props.session.input.resolveText(query());
        } else props.session.resolve(results()[index()]?.item);
        break;
      case 'Escape':
        props.session.resolve(undefined);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  queueMicrotask(() => {
    input?.focus();
    // Input boxes preselect the name without its extension (rename foo.asm → "foo").
    const v = props.session.input?.value;
    if (v) input.setSelectionRange(0, v.lastIndexOf('.') > 0 ? v.lastIndexOf('.') : v.length);
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside dismiss; keyboard users press Escape
    <div class="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && props.session.resolve(undefined)}>
      <div class="palette" role="dialog" aria-label={props.session.placeholder}>
        <input
          ref={input}
          class="palette-input"
          placeholder={props.session.placeholder}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={onKey}
          onBlur={() => queueMicrotask(() => document.activeElement !== input && props.session.resolve(undefined))}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={`palette-item-${index()}`}
          spellcheck={false}
        />
        <Show when={props.session.input}>
          <div class="palette-hint" classList={{ error: !!inputError() }}>
            {inputError() ?? tr('Press Enter to confirm or Escape to cancel')}
          </div>
        </Show>
        <div class="palette-list" id="palette-list" role="listbox" ref={list} hidden={!!props.session.input}>
          <For each={results()} fallback={<div class="palette-empty">{tr('No matching results')}</div>}>
            {(r, i) => (
              // biome-ignore lint/a11y/useFocusableInteractive: listbox options stay unfocusable; focus is on the combobox (aria-activedescendant)
              <div
                class="palette-item"
                classList={{ active: i() === index() }}
                id={`palette-item-${i()}`}
                data-index={i()}
                role="option"
                aria-selected={i() === index()}
                onMouseMove={() => i() !== index() && setIndex(i())}
                onMouseDown={(e) => {
                  e.preventDefault();
                  props.session.resolve(r.item);
                }}
              >
                <span class="palette-label">
                  <Show when={r.item.prefix}>
                    <span class="palette-prefix">
                      <Highlighted text={`${r.item.prefix}: `} positions={r.match.positions} offset={0} />
                    </span>
                  </Show>
                  <Highlighted
                    text={r.item.label}
                    positions={r.match.positions}
                    offset={r.item.prefix ? r.item.prefix.length + 2 : 0}
                  />
                </span>
                <Show when={r.item.description}>
                  <span class="palette-desc">{r.item.description}</span>
                </Show>
                <Show when={r.item.keybinding}>
                  <kbd class="palette-kbd">{r.item.keybinding}</kbd>
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

/** Pick lists and input boxes (Go to File, Attach to Process, Rename, …). */
export function QuickPick(): JSX.Element {
  return (
    <Show when={paletteSession()} keyed>
      {(s) => <Palette session={s} />}
    </Show>
  );
}
