/** Raw stack (spec section 9): slots from the stack pointer, annotated with
 * return addresses (→ symbols), Win64 shadow space and saved registers;
 * warns when an assembly function has no unwind data. */

import { For, type JSX, Show } from 'solid-js';
import { tr, trx } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { debugApi, type FrameInfo, type StackSlot } from './api.ts';
import { showMemory } from './MemoryView.tsx';
import { currentStop, isStopped } from './session.ts';
import { createStopData } from './stopData.ts';

/** The notes as opcode_gdb.py writes them, in the language of the interface. */
function noteText(note: string): string {
  const m = /^(?:(return address) of (.+) → (.+)|saved (\S+) \((.+)\)|shadow space for (.+))$/.exec(note);
  if (!m) return note;
  if (m[1]) return tr('return address of {0} → {1}', m[2], m[3]);
  return m[4] ? tr('saved {0} ({1})', m[4], m[5]) : tr('shadow space for {0}', m[6]);
}

export function StackView(): JSX.Element {
  const data = createStopData(currentStop, async () =>
    debugApi.request<{ slots: StackSlot[]; frames: FrameInfo[] }>('opcode/stack', { count: 64 }),
  );
  const noUnwind = () => (data()?.frames ?? []).filter((f) => f.unwindInfo === false);
  return (
    <div class="stack-view panel-scroll" data-raw-stack>
      <Show
        when={isStopped()}
        fallback={<p class="dbg-empty">{tr('The raw stack appears when the program stops.')}</p>}
      >
        <Show when={noUnwind().length}>
          <div class="setup-result broken stack-warn" data-unwind-warning>
            <Icon name="warning" size={16} />
            <span>
              {trx(
                'No unwind data (.pdata) for {0}. Leaf functions do not need it; otherwise the call stack above may be unreliable. GAS: add {1} directives; NASM: write {2} (see the mixed C++/assembly template).',
                noUnwind()
                  .map((f) => f.name)
                  .join(', '),
                <code>.seh_*</code>,
                <code>.pdata/.xdata</code>,
              )}
            </span>
          </div>
        </Show>
        <table class="stack-table mono">
          <thead>
            <tr>
              <th>{tr('Address')}</th>
              <th>{tr('Value')}</th>
              <th>{tr('Meaning')}</th>
            </tr>
          </thead>
          <tbody>
            <For each={data()?.slots ?? []}>
              {(s, i) => {
                const prevFrame = () => data()?.slots[i() - 1]?.frame;
                return (
                  <>
                    <Show when={s.frame && s.frame !== prevFrame()}>
                      <tr class="stack-frame-sep">
                        <td colSpan={3}>{s.frame}</td>
                      </tr>
                    </Show>
                    <tr
                      classList={{ 'stack-ret': s.notes.some((n) => n.startsWith('return address')) }}
                      data-slot={s.address}
                    >
                      <td>
                        <button type="button" class="btn-link mono" onClick={() => void showMemory(s.address)}>
                          {s.address}
                        </button>
                      </td>
                      <td>{s.value}</td>
                      <td class="stack-notes" data-notes={s.notes.join('; ')}>
                        {s.notes.map(noteText).join('; ')}
                        <Show when={s.symbol}>
                          <span class="muted">{s.notes.length ? ` (${s.symbol})` : `→ ${s.symbol}`}</span>
                        </Show>
                      </td>
                    </tr>
                  </>
                );
              }}
            </For>
          </tbody>
        </table>
      </Show>
    </div>
  );
}
