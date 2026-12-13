/** Raw stack (spec section 9): slots from the stack pointer, annotated with
 * return addresses (→ symbols), Win64 shadow space and saved registers;
 * warns when an assembly function has no unwind data. */
import { For, type JSX, Show } from 'solid-js';
import { Icon } from '../ui/Icon.tsx';
import { debugApi, type FrameInfo, type StackSlot } from './api.ts';
import { showMemory } from './MemoryView.tsx';
import { isStopped, stopTick } from './session.ts';
import { createStopData } from './stopData.ts';

export function StackView(): JSX.Element {
  const data = createStopData(
    () => (isStopped() ? stopTick() : null),
    async () => debugApi.request<{ slots: StackSlot[]; frames: FrameInfo[] }>('opcode/stack', { count: 64 }),
  );
  const noUnwind = () => (data()?.frames ?? []).filter((f) => f.unwindInfo === false);
  return (
    <div class="stack-view panel-scroll" data-raw-stack>
      <Show when={isStopped()} fallback={<p class="dbg-empty">The raw stack appears when the program stops.</p>}>
        <Show when={noUnwind().length}>
          <div class="setup-result broken stack-warn" data-unwind-warning>
            <Icon name="warning" size={16} />
            <span>
              No unwind data (.pdata) for{' '}
              {noUnwind()
                .map((f) => f.name)
                .join(', ')}
              . Leaf functions do not need it; otherwise the call stack above may be unreliable. GAS: add{' '}
              <code>.seh_*</code> directives; NASM: write
              <code>.pdata</code>/<code>.xdata</code> (see the mixed C++/assembly template).
            </span>
          </div>
        </Show>
        <table class="stack-table mono">
          <thead>
            <tr>
              <th>Address</th>
              <th>Value</th>
              <th>Meaning</th>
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
                        {s.notes.join('; ')}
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
