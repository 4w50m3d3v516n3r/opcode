import { createEffect, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '../ui/Icon.tsx';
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
          title="New Terminal"
          aria-label="New Terminal"
          onClick={() => createTerminal()}
        >
          <Icon name="newFile" size={14} />
        </button>
        <Show when={activeTerminal() !== null}>
          <button
            type="button"
            class="icon-btn"
            title="Kill Terminal"
            aria-label="Kill Terminal"
            onClick={() => killTerminal(activeTerminal() as number)}
          >
            <Icon name="close" size={14} />
          </button>
        </Show>
      </div>
      <div class="terminal-body" ref={host} />
    </div>
  );
}
