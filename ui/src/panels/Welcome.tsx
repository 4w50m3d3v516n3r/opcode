import { For, type JSX } from 'solid-js';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { keyFor } from '../workbench/keys.ts';

interface Action {
  icon: IconName;
  label: string;
  command?: string;
  note?: string;
}

const START: Action[] = [
  { icon: 'folder', label: 'Open Folder…', command: 'file.openFolder' },
  { icon: 'files', label: 'Open File…', command: 'file.openFile' },
  { icon: 'search', label: 'Go to File…', command: 'workbench.quickOpen' },
  { icon: 'output', label: 'New Terminal', command: 'terminal.new' },
  { icon: 'newFile', label: 'New Project…', command: 'project.new' },
  { icon: 'chip', label: 'Set Up Toolchains…', command: 'toolchains.setup' },
];

const EXPLORE: Action[] = [
  { icon: 'command', label: 'Show All Commands', command: 'workbench.showCommands' },
  { icon: 'theme', label: 'Color Theme', command: 'workbench.selectTheme' },
  { icon: 'settings', label: 'Settings', command: 'workbench.openSettings' },
  { icon: 'command', label: 'Keyboard Shortcuts', command: 'keybindings.open' },
  { icon: 'plugins', label: 'Plugins', command: 'workbench.showPlugins' },
  { icon: 'chip', label: 'Claude', command: 'claude.show' },
];

function ActionList(props: { title: string; items: Action[] }): JSX.Element {
  return (
    <section class="welcome-section">
      <h2>{props.title}</h2>
      <ul>
        <For each={props.items}>
          {(a) => {
            const key = a.command ? keyFor(a.command) : undefined;
            return (
              <li>
                <button
                  type="button"
                  class="welcome-action"
                  disabled={!a.command}
                  onClick={() => a.command && run(a.command)}
                  title={a.note ? `Arrives in milestone ${a.note}` : undefined}
                >
                  <Icon name={a.icon} size={16} />
                  <span>{a.label}</span>
                  {a.note && <span class="pill">{a.note}</span>}
                  {key && <kbd>{formatKey(key)}</kbd>}
                </button>
              </li>
            );
          }}
        </For>
      </ul>
    </section>
  );
}

export function Welcome(): JSX.Element {
  return (
    <div class="welcome">
      <div class="welcome-inner">
        <header class="welcome-hero">
          <svg viewBox="0 0 1024 1024" width="52" height="52" aria-hidden="true" class="welcome-mark">
            <path
              d="M300 336 L496 512 L300 688"
              fill="none"
              stroke="var(--op-accent-base)"
              stroke-width="92"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
            <rect class="logo-cursor" x="548" y="644" width="196" height="88" rx="44" fill="var(--op-accent-base)" />
          </svg>
          <div>
            <h1>opcode</h1>
            <p class="welcome-tag">
              C <span>·</span> C++ <span>·</span> NASM <span>·</span> GAS — on the GNU toolchain
            </p>
          </div>
        </header>
        <div class="welcome-grid">
          <ActionList title="Start" items={START} />
          <ActionList title="Explore" items={EXPLORE} />
        </div>
        <p class="welcome-foot">
          Every action is a command: press Ctrl+Shift+P and type. Drag any panel tab to re-dock it.
        </p>
      </div>
    </div>
  );
}
