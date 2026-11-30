import { getCurrentWindow } from '@tauri-apps/api/window';
import { createSignal, type JSX, onCleanup, onMount } from 'solid-js';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { settings } from '../core/settings.ts';
import { DebugToolbar } from '../debug/DebugToolbar.tsx';
import { keyFor } from '../workbench/keys.ts';
import { Icon, Logo } from './Icon.tsx';

export function TitleBar(): JSX.Element {
  const [maximized, setMaximized] = createSignal(false);
  onMount(() => {
    const w = getCurrentWindow();
    const sync = async () => setMaximized(await w.isMaximized());
    void sync();
    const un = w.onResized(sync);
    onCleanup(() => void un.then((f) => f()));
  });
  const paletteKey = () => {
    const k = keyFor('workbench.showCommands');
    return k ? formatKey(k) : '';
  };

  return (
    <header class="titlebar" data-tauri-drag-region>
      <div class="tb-brand" data-tauri-drag-region>
        <Logo size={16} />
        <span class="tb-name" data-tauri-drag-region>
          opcode
        </span>
      </div>
      <div class="tb-spacer" data-tauri-drag-region />
      <button
        type="button"
        class="tb-search"
        onClick={() => run('workbench.showCommands')}
        aria-label="Search commands"
        title="Search commands"
      >
        <Icon name="search" size={14} />
        <span class="tb-search-text">Search commands</span>
        <kbd>{paletteKey()}</kbd>
      </button>
      <div class="tb-spacer" data-tauri-drag-region />
      <DebugToolbar />
      <div class="tb-config" role="group" aria-label="Build configuration">
        <button
          type="button"
          onClick={() => run('workbench.selectConfiguration')}
          title="Build configuration"
          aria-label={`Build configuration: ${settings.get<string>('build.configuration')}`}
        >
          {settings.state.values['build.configuration'] as string}
          <Icon name="chevronDown" size={12} />
        </button>
        <span class="tb-config-sep" />
        <button
          type="button"
          onClick={() => run('workbench.selectArchitecture')}
          title="Target architecture"
          aria-label={`Target architecture: ${settings.get<string>('build.architecture')}`}
        >
          {settings.state.values['build.architecture'] as string}
          <Icon name="chevronDown" size={12} />
        </button>
      </div>
      <div class="tb-window">
        <button type="button" class="tb-btn" onClick={() => run('window.minimize')} aria-label="Minimize">
          <Icon name="minimize" size={14} />
        </button>
        <button
          type="button"
          class="tb-btn"
          onClick={() => run('window.toggleMaximize')}
          aria-label={maximized() ? 'Restore' : 'Maximize'}
        >
          <Icon name={maximized() ? 'restore' : 'maximize'} size={13} />
        </button>
        <button type="button" class="tb-btn tb-close" onClick={() => run('window.close')} aria-label="Close">
          <Icon name="close" size={15} />
        </button>
      </div>
    </header>
  );
}
