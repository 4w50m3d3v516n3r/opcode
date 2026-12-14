import { For, type JSX } from 'solid-js';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { keyFor } from '../workbench/keys.ts';

interface Action {
  icon: IconName;
  label: string;
  command?: string;
  note?: string;
}

const START: Action[] = [
  { icon: 'folder', label: mark('Open Folder…'), command: 'file.openFolder' },
  { icon: 'files', label: mark('Open File…'), command: 'file.openFile' },
  { icon: 'search', label: mark('Go to File…'), command: 'workbench.quickOpen' },
  { icon: 'output', label: mark('New Terminal'), command: 'terminal.new' },
  { icon: 'newFile', label: mark('New Project…'), command: 'project.new' },
  { icon: 'chip', label: mark('Set Up Toolchains…'), command: 'toolchains.setup' },
];

const EXPLORE: Action[] = [
  { icon: 'theme', label: mark('Color Theme'), command: 'workbench.selectTheme' },
  { icon: 'settings', label: mark('Settings'), command: 'workbench.openSettings' },
  { icon: 'command', label: mark('Keyboard Shortcuts'), command: 'keybindings.open' },
  { icon: 'plugins', label: mark('Plugins'), command: 'workbench.showPlugins' },
  { icon: 'chip', label: mark('Claude'), command: 'claude.show' },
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
                  title={a.note ? tr('Arrives in milestone {0}', a.note) : undefined}
                >
                  <Icon name={a.icon} size={16} />
                  <span>{tr(a.label)}</span>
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
              C <span>·</span> C++ <span>·</span> NASM <span>·</span> {tr('GAS — on the GNU toolchain')}
            </p>
          </div>
        </header>
        <div class="welcome-grid">
          <ActionList title={tr('Start')} items={START} />
          <ActionList title={tr('Explore')} items={EXPLORE} />
        </div>
        <p class="welcome-foot">
          {tr(
            "Everything is in the menus and toolbars. Drag a window's tab to dock it elsewhere; debugging switches to its own window layout and back.",
          )}
        </p>
      </div>
    </div>
  );
}
