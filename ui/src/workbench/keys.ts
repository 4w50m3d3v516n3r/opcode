/** Global keyboard handling on top of the keybinding resolver. */
import { createSignal } from 'solid-js';
import { run } from '../core/commands.ts';
import type { DiscoveredPlugin } from '../core/ipc.ts';
import { eventToKey, findConflicts, formatKey, type Keybinding, KeybindingResolver } from '../core/keybindings.ts';
import { compose, type KeymapId, type UserBinding } from '../core/keymaps.ts';
import { log } from '../core/log.ts';
import { settings } from '../core/settings.ts';

const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: 'ctrl+k ctrl+t', command: 'workbench.selectTheme', source: 'default' },
  { key: 'ctrl+b', command: 'workbench.toggleSidebar', source: 'default' },
  { key: 'ctrl+alt+b', command: 'workbench.toggleAuxiliaryBar', source: 'default' },
  { key: 'ctrl+j', command: 'workbench.togglePanel', source: 'default' },
  { key: 'ctrl+,', command: 'workbench.openSettings', source: 'default' },
  { key: 'ctrl+k ctrl+s', command: 'keybindings.open', source: 'default' },
  { key: 'ctrl+shift+u', command: 'workbench.showOutput', source: 'default' },
  { key: 'ctrl+shift+x', command: 'workbench.showPlugins', source: 'default' },
  { key: 'ctrl+=', command: 'workbench.zoomIn', source: 'default' },
  { key: 'ctrl+-', command: 'workbench.zoomOut', source: 'default' },
  { key: 'ctrl+0', command: 'workbench.zoomReset', source: 'default' },
  { key: 'ctrl+w', command: 'workbench.closeActiveEditor', source: 'default' },
  { key: 'ctrl+p', command: 'workbench.quickOpen', source: 'default' },
  { key: 'ctrl+o', command: 'file.openFile', source: 'default' },
  { key: 'ctrl+k ctrl+o', command: 'file.openFolder', source: 'default' },
  { key: 'ctrl+s', command: 'file.save', source: 'default' },
  { key: 'ctrl+k s', command: 'file.saveAll', source: 'default' },
  { key: 'ctrl+n', command: 'file.newFile', source: 'default' },
  { key: 'ctrl+shift+e', command: 'workbench.showExplorer', source: 'default' },
  { key: 'ctrl+shift+f', command: 'workbench.showSearch', source: 'default' },
  { key: 'ctrl+shift+m', command: 'workbench.showProblems', source: 'default' },
  { key: 'ctrl+`', command: 'terminal.toggle', source: 'default' },
  { key: 'ctrl+shift+`', command: 'terminal.new', source: 'default' },
  { key: 'ctrl+k ctrl+c', command: 'editor.action', args: { id: 'editor.action.addCommentLine' }, source: 'default' },
  {
    key: 'ctrl+k ctrl+u',
    command: 'editor.action',
    args: { id: 'editor.action.removeCommentLine' },
    source: 'default',
  },
  { key: 'ctrl+k ctrl+m', command: 'editor.changeLanguage', source: 'default' },
  { key: 'shift+alt+f', command: 'editor.action', args: { id: 'editor.action.formatDocument' }, source: 'default' },
  { key: 'ctrl+shift+o', command: 'editor.action', args: { id: 'editor.action.quickOutline' }, source: 'default' },
  { key: 'ctrl+shift+b', command: 'build.build', source: 'default' },
  { key: 'f7', command: 'build.build', source: 'default' },
  { key: 'ctrl+f7', command: 'build.buildFile', source: 'default' },
  { key: 'ctrl+alt+f7', command: 'build.rebuild', source: 'default' },
  { key: 'ctrl+break', command: 'build.cancel', source: 'default' },
  { key: 'ctrl+f5', command: 'build.run', source: 'default' },
  { key: 'f5', command: 'debug.start', source: 'default' },
  { key: 'shift+f5', command: 'debug.stop', source: 'default' },
  { key: 'ctrl+shift+f5', command: 'debug.restart', source: 'default' },
  { key: 'f6', command: 'debug.pause', source: 'default' },
  { key: 'f9', command: 'debug.toggleBreakpoint', source: 'default' },
  { key: 'f10', command: 'debug.stepOver', source: 'default' },
  { key: 'f11', command: 'debug.stepInto', source: 'default' },
  { key: 'shift+f11', command: 'debug.stepOut', source: 'default' },
  { key: 'ctrl+f10', command: 'debug.runToCursor', source: 'default' },
  { key: 'ctrl+shift+f10', command: 'debug.setNextStatement', source: 'default' },
  { key: 'ctrl+alt+i', command: 'debug.toggleInstructionStepping', source: 'default' },
  { key: 'ctrl+shift+n', command: 'project.new', source: 'default' },
  { key: 'ctrl+shift+r', command: 'refactor.quickActions', source: 'default' },
  // Visual Studio's chords (Ctrl+Alt+letter is AltGr on many layouts).
  { key: 'ctrl+r ctrl+m', command: 'refactor.extractFunction', source: 'default' },
  { key: 'ctrl+r ctrl+v', command: 'refactor.extractVariable', source: 'default' },
  { key: 'ctrl+r ctrl+i', command: 'refactor.inline', source: 'default' },
  { key: 'ctrl+r ctrl+s', command: 'refactor.changeSignature', source: 'default' },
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
  'ctrl+f5',
  'ctrl+shift+n',
  'f6',
  'f9',
  'f10',
  'f11',
  'shift+f5',
  'shift+f11',
]);

let resolver = new KeybindingResolver(DEFAULT_KEYBINDINGS);
const [pendingChord, setPendingChord] = createSignal<string | null>(null);
const [effective, setEffective] = createSignal<Keybinding[]>(DEFAULT_KEYBINDINGS);
let pluginBindings: Keybinding[] = [];
/** The keybinding editor records keys: shortcuts must not fire meanwhile. */
let recording = false;

/** Every binding in effect (defaults, plugins, keymap preset, user), in order. */
export { effective as effectiveKeybindings, pendingChord };

export function setRecording(on: boolean): void {
  recording = on;
  resolver.cancelPending();
  setPendingChord(null);
}

function rebuild(): void {
  const all = compose(
    DEFAULT_KEYBINDINGS,
    pluginBindings,
    (settings.get<string>('keyboard.keymap') ?? 'default') as KeymapId,
    settings.get<UserBinding[]>('keyboard.bindings') ?? [],
  );
  for (const c of findConflicts(all)) {
    // A user's or a preset's deliberate override is not worth a warning.
    if (c.winner.source === 'user' || c.winner.source.startsWith('keymap:')) continue;
    log.warn(
      `keybinding ${formatKey(c.key)}: '${c.winner.command}' (${c.winner.source}) overrides ${c.losers.map((l) => `'${l.command}' (${l.source})`).join(', ')}`,
    );
  }
  resolver = new KeybindingResolver(all);
  setEffective(all);
}

export function setPluginKeybindings(plugins: DiscoveredPlugin[]): void {
  pluginBindings = plugins.flatMap((p) =>
    p.manifest.contributes.keybindings.map((k) => ({
      key: k.key,
      command: k.command,
      args: k.args,
      source: `plugin:${p.manifest.id}`,
    })),
  );
  rebuild();
}

settings.onChange((keys) => {
  if (keys.includes('keyboard.keymap') || keys.includes('keyboard.bindings')) rebuild();
});

export function keyFor(command: string, args?: unknown): string | undefined {
  // Reading the signal makes callers in reactive scope follow keymap changes.
  effective();
  return resolver.keyFor(command, args);
}

/** The menu bar sees every key first (Alt, mnemonics, arrows in an open menu). */
let menuKeys: ((e: KeyboardEvent) => boolean) | null = null;
export function setMenuKeyHandler(fn: ((e: KeyboardEvent) => boolean) | null): void {
  menuKeys = fn;
}

function isTextInput(el: EventTarget | null): boolean {
  return el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

let chordTimer: ReturnType<typeof setTimeout> | undefined;

export function installKeyListener(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (recording) return;
      if (menuKeys?.(e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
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
      // Inside the editor, unbound keys belong to Monaco (Ctrl+F find, Ctrl+G go to line, …).
      const inEditor = e.target instanceof Element && !!e.target.closest('.monaco-editor');
      if (SWALLOW.has(key) && !inEditor) e.preventDefault();
    },
    true,
  );
  if (!import.meta.env.DEV) window.addEventListener('contextmenu', (e) => e.preventDefault());
}
