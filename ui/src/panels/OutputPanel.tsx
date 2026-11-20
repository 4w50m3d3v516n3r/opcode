import { createEffect, For, type JSX, on } from 'solid-js';
import { activeChannel, channels, setActiveChannel } from '../core/log.ts';

function time(t: number): string {
  const d = new Date(t);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

export function OutputPanel(): JSX.Element {
  let scroller!: HTMLDivElement;
  const lines = () => channels[activeChannel()] ?? [];
  createEffect(
    on(
      () => lines().length,
      () => {
        if (!scroller) return;
        const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
        if (nearBottom) queueMicrotask(() => scroller.scrollTo({ top: scroller.scrollHeight }));
      },
    ),
  );
  return (
    <div class="output-panel">
      <div class="panel-toolbar">
        <select
          class="select"
          aria-label="Output channel"
          value={activeChannel()}
          onChange={(e) => setActiveChannel(e.currentTarget.value)}
        >
          <For each={Object.keys(channels)}>{(c) => <option value={c}>{c}</option>}</For>
        </select>
      </div>
      <div class="output-lines" ref={scroller} role="log">
        <For each={lines()}>
          {(l) => (
            <div class={`out-line out-${l.level}`}>
              <span class="out-time">{time(l.time)}</span>
              <span class="out-msg">{l.message}</span>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
