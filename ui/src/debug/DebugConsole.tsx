/** Debug Console: program output (when not in an external console), GDB
 * messages, and a GDB command line (CLI commands, `print`, `x/8gx $rsp`, ...). */

import { createEffect, createSignal, For, type JSX, on } from 'solid-js';
import { run } from '../core/commands.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { createOutputMenu } from '../ui/outputMenu.tsx';
import { consoleInput, debug, isActive } from './session.ts';

export function DebugConsole(): JSX.Element {
  let body!: HTMLDivElement;
  const [value, setValue] = createSignal('');
  const menu = createOutputMenu(tr('Debug Console'), 'debug.clearConsole');
  const history: string[] = [];
  let pos = 0;
  // Follow the output, unless the user scrolled up from where it was left.
  let left = 0;
  createEffect(
    on(
      () => [debug.console.length, debug.console[debug.console.length - 1]?.text],
      () => {
        if (debug.console.length <= 1) left = 0; // a new session
        requestAnimationFrame(() => {
          if (!body || body.scrollTop < left - 4) return;
          body.scrollTo({ top: body.scrollHeight });
          left = body.scrollTop;
        });
      },
    ),
  );
  return (
    <div class="dbg-console" data-debug-console>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the menu's commands are in the palette and on the button */}
      <div class="dbg-console-body panel-scroll" ref={body} onContextMenu={menu.onContextMenu}>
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
          left = 0;
          void consoleInput(t);
        }}
      >
        <span class="mono muted">(gdb)</span>
        <input
          class="input mono"
          value={value()}
          disabled={!isActive()}
          placeholder={
            isActive()
              ? tr('GDB command, e.g. print values[0] or x/8gx $rsp')
              : tr('Start debugging to use the GDB console')
          }
          onInput={(e) => setValue(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && pos > 0) setValue(history[--pos] ?? '');
            if (e.key === 'ArrowDown' && pos < history.length) setValue(history[++pos] ?? '');
          }}
          aria-label={tr('GDB command')}
          data-field="gdb-console"
        />
        <button
          type="button"
          class="icon-btn"
          title={tr('Clear Debug Console')}
          aria-label={tr('Clear Debug Console')}
          onClick={() => run('debug.clearConsole')}
        >
          <Icon name="clearAll" size={14} />
        </button>
      </form>
      {menu.view()}
    </div>
  );
}
