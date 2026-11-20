/** Global keyboard handling on top of the keybinding resolver. */
import { createSignal } from 'solid-js';
import { run } from '../core/commands.ts';
import type { DiscoveredPlugin } from '../core/ipc.ts';
import { eventToKey, findConflicts, formatKey, type Keybinding, KeybindingResolver } from '../core/keybindings.ts';
import { log } from '../core/log.ts';

const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: 'ctrl+shift+p', command: 'workbench.showCommands', source: 'default' },
  { key: 'f1', command: 'workbench.showCommands', source: 'default' },
  { key: 'ctrl+k ctrl+t', command: 'workbench.selectTheme', source: 'default' },
  { key: 'ctrl+b', command: 'workbench.toggleSidebar', source: 'default' },
  { key: 'ctrl+alt+b', command: 'workbench.toggleAuxiliaryBar', source: 'default' },
  { key: 'ctrl+j', command: 'workbench.togglePanel', source: 'default' },
  { key: 'ctrl+,', command: 'workbench.openSettings', source: 'default' },
  { key: 'ctrl+shift+u', command: 'workbench.showOutput', source: 'default' },
  { key: 'ctrl+shift+x', command: 'workbench.showPlugins', source: 'default' },
  { key: 'ctrl+=', command: 'workbench.zoomIn', source: 'default' },
  { key: 'ctrl+-', command: 'workbench.zoomOut', source: 'default' },
  { key: 'ctrl+0', command: 'workbench.zoomReset', source: 'default' },
  { key: 'ctrl+w', command: 'workbench.closeActiveEditor', source: 'default' },
];

/** Browser shortcuts that must never reach WebView2's default handling. */
const SWALLOW = new Set([
  'f5',
  'ctrl+r',
  'ctrl+shift+r',
  'ctrl+p',
  'ctrl+f',
  'ctrl+g',
  'ctrl+u',
  'ctrl+s',
  'ctrl+o',
  'ctrl+n',
  'ctrl+h',
  'ctrl+j',
  'f3',
  'f7',
]);

let resolver = new KeybindingResolver(DEFAULT_KEYBINDINGS);
const [pendingChord, setPendingChord] = createSignal<string | null>(null);

export { pendingChord };

export function setPluginKeybindings(plugins: DiscoveredPlugin[]): void {
  const fromPlugins: Keybinding[] = plugins.flatMap((p) =>
    p.manifest.contributes.keybindings.map((k) => ({
      key: k.key,
      command: k.command,
      args: k.args,
      source: `plugin:${p.manifest.id}`,
    })),
  );
  const all = [...DEFAULT_KEYBINDINGS, ...fromPlugins];
  for (const c of findConflicts(all)) {
    log.warn(
      `keybinding ${formatKey(c.key)}: '${c.winner.command}' (${c.winner.source}) overrides ${c.losers.map((l) => `'${l.command}' (${l.source})`).join(', ')}`,
    );
  }
  resolver = new KeybindingResolver(all);
}

export function keyFor(command: string): string | undefined {
  return resolver.keyFor(command);
}

function isTextInput(el: EventTarget | null): boolean {
  return el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

let chordTimer: ReturnType<typeof setTimeout> | undefined;

export function installKeyListener(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      const key = eventToKey(e);
      if (!key) return;
      // Plain typing in inputs belongs to the input.
      const hasCommandModifier = e.ctrlKey || e.altKey || e.metaKey || /^f\d+$/.test(key.split('+').pop() ?? '');
      if (isTextInput(e.target) && !hasCommandModifier && !pendingChord()) return;

      const result = resolver.press(key);
      clearTimeout(chordTimer);
      if (result.kind === 'pending') {
        e.preventDefault();
        e.stopPropagation();
        setPendingChord(formatKey(result.prefix));
        chordTimer = setTimeout(() => {
          resolver.cancelPending();
          setPendingChord(null);
        }, 2500);
        return;
      }
      const wasPending = pendingChord();
      setPendingChord(null);
      if (result.kind === 'match') {
        e.preventDefault();
        e.stopPropagation();
        void run(result.binding.command, result.binding.args);
        return;
      }
      if (wasPending) {
        e.preventDefault();
        log.info(`(${wasPending} ${formatKey(key)}) is not a command`);
        return;
      }
      if (SWALLOW.has(key)) e.preventDefault();
    },
    true,
  );
  if (!import.meta.env.DEV) window.addEventListener('contextmenu', (e) => e.preventDefault());
}
