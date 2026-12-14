import { getCurrentWindow } from '@tauri-apps/api/window';
import { createSignal, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { debug, isActive } from '../debug/session.ts';
import { tr } from '../i18n/i18n.ts';
import { workspace } from '../workspace/workspace.ts';
import { Icon, Logo } from './Icon.tsx';
import { MenuBar } from './MenuBar.tsx';

/** Title bar, Visual Studio style: logo, menu bar, the open folder's name, window buttons. */
export function TitleBar(): JSX.Element {
  const [maximized, setMaximized] = createSignal(false);
  onMount(() => {
    const w = getCurrentWindow();
    const sync = async () => setMaximized(await w.isMaximized());
    void sync();
    const un = w.onResized(sync);
    onCleanup(() => void un.then((f) => f()));
  });
  const mode = () =>
    debug.status === 'stopped'
      ? debug.stopReason
        ? tr('Debugging · Paused ({0})', tr(debug.stopReason))
        : tr('Debugging · Paused')
      : debug.status === 'starting'
        ? tr('Debugging · Starting…')
        : isActive()
          ? tr('Debugging · Running')
          : null;

  return (
    <header class="titlebar" data-tauri-drag-region>
      <div class="tb-brand" data-tauri-drag-region title="Opcode">
        <Logo size={16} />
      </div>
      <MenuBar />
      <div class="tb-spacer" data-tauri-drag-region />
      <div class="tb-title" data-tauri-drag-region>
        <span class="tb-project" data-tauri-drag-region>
          {workspace()?.name ?? 'opcode'}
        </span>
        <Show when={mode()}>
          <span
            class="tb-mode"
            data-tauri-drag-region
            data-state={debug.status}
            title={debug.stopDescription ?? undefined}
          >
            {mode()}
          </span>
        </Show>
      </div>
      <div class="tb-spacer" data-tauri-drag-region />
      <div class="tb-window">
        <button type="button" class="tb-btn" onClick={() => run('window.minimize')} aria-label={tr('Minimize')}>
          <Icon name="minimize" size={14} />
        </button>
        <button
          type="button"
          class="tb-btn"
          onClick={() => run('window.toggleMaximize')}
          aria-label={maximized() ? tr('Restore') : tr('Maximize')}
        >
          <Icon name={maximized() ? 'restore' : 'maximize'} size={13} />
        </button>
        <button type="button" class="tb-btn tb-close" onClick={() => run('window.close')} aria-label={tr('Close')}>
          <Icon name="close" size={15} />
        </button>
      </div>
    </header>
  );
}
