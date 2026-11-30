/** Debug Console: program output (when not in an external console), GDB
 * messages, and a GDB command line (CLI commands, `print`, `x/8gx $rsp`, ...). */
import { createEffect, createSignal, For, type JSX, on } from 'solid-js';
import { consoleInput, debug, isActive } from './session.ts';

export function DebugConsole(): JSX.Element {
  let body!: HTMLDivElement;
  const [value, setValue] = createSignal('');
  const history: string[] = [];
  let pos = 0;
  createEffect(
    on(
      () => debug.console.length,
      () => {
        requestAnimationFrame(() => body?.scrollTo({ top: body.scrollHeight }));
      },
    ),
  );
  return (
    <div class="dbg-console" data-debug-console>
      <div class="dbg-console-body panel-scroll" ref={body}>
        <For each={debug.console}>{(l) => <span class={`dbg-out dbg-out-${l.category}`}>{l.text}</span>}</For>
      </div>
      <form
        class="dbg-console-input"
        onSubmit={(e) => {
          e.preventDefault();
          const t = value().trim();
          if (!t) return;
          history.push(t);
          pos = history.length;
          setValue('');
          void consoleInput(t);
        }}
      >
        <span class="mono muted">(gdb)</span>
        <input
          class="input mono"
          value={value()}
          disabled={!isActive()}
          placeholder={
            isActive() ? 'GDB command, e.g. print values[0] or x/8gx $rsp' : 'Start debugging to use the GDB console'
          }
          onInput={(e) => setValue(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && pos > 0) setValue(history[--pos] ?? '');
            if (e.key === 'ArrowDown' && pos < history.length) setValue(history[++pos] ?? '');
          }}
          aria-label="GDB command"
          data-field="gdb-console"
        />
      </form>
    </div>
  );
}
