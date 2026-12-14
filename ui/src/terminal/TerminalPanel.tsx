import { createEffect, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { createOutputMenu } from '../ui/outputMenu.tsx';
import {
  activeTerminal,
  createTerminal,
  getSession,
  killTerminal,
  setActiveTerminal,
  terminalSessions,
} from './terminals.ts';

export function TerminalPanel(): JSX.Element {
  let host!: HTMLDivElement;
  const menu = createOutputMenu(
    tr('Terminal'),
    'terminal.clear',
    () => getSession(activeTerminal())?.term.getSelection() ?? '',
  );
  const ro = new ResizeObserver(() => fitActive());

  function fitActive(): void {
    const s = getSession(activeTerminal());
    if (s && host?.isConnected && host.clientWidth > 0) {
      try {
        s.fit.fit();
      } catch {
        // xterm throws if measured before the font loads; the next resize fixes it.
      }
    }
  }

  onMount(async () => {
    ro.observe(host);
    if (terminalSessions().length === 0) await createTerminal();
  });
  onCleanup(() => {
    ro.disconnect();
    // Detach (not dispose) so the shell keeps running while the panel is hidden.
    for (const s of terminalSessions()) if (s.element.parentElement === host) host.removeChild(s.element);
  });

  createEffect(
    on(activeTerminal, (id) => {
      const s = getSession(id);
      if (!host) return;
      host.replaceChildren(...(s ? [s.element] : []));
      queueMicrotask(() => {
        fitActive();
        s?.term.focus();
      });
    }),
  );

  return (
    <div class="terminal-panel">
      <div class="terminal-bar">
        <For each={terminalSessions()}>
          {(s, i) => (
            <button
              type="button"
              class="terminal-tab"
              classList={{ active: activeTerminal() === s.id, exited: s.exited }}
              onClick={() => setActiveTerminal(s.id)}
            >
              {i() + 1}: {s.title}
            </button>
          )}
        </For>
        <div class="sb-spacer" />
        <button
          type="button"
          class="icon-btn"
          title={tr('New Terminal')}
          aria-label={tr('New Terminal')}
          onClick={() => createTerminal()}
        >
          <Icon name="newFile" size={14} />
        </button>
        <Show when={activeTerminal() !== null}>
          <button
            type="button"
            class="icon-btn"
            title={tr('Clear Terminal')}
            aria-label={tr('Clear Terminal')}
            onClick={() => run('terminal.clear')}
          >
            <Icon name="clearAll" size={14} />
          </button>
          <button
            type="button"
            class="icon-btn"
            title={tr('Kill Terminal')}
            aria-label={tr('Kill Terminal')}
            onClick={() => killTerminal(activeTerminal() as number)}
          >
            <Icon name="close" size={14} />
          </button>
        </Show>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the menu's commands are in the palette and on the button */}
      <div class="terminal-body" ref={host} onContextMenu={menu.onContextMenu} />
      {menu.view()}
    </div>
  );
}
