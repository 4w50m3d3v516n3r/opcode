/** Keyboard Shortcuts (spec section 13): presets, remapping with conflict
 *  detection, per-command reset. */

import { createMemo, createSignal, For, type JSX, onCleanup, Show } from 'solid-js';
import { commandList } from '../core/commands.ts';
import { eventToKey, findConflicts, formatKey, type Keybinding } from '../core/keybindings.ts';
import { conflictsFor, KEYMAPS, type KeymapId, type UserBinding } from '../core/keymaps.ts';
import { settings } from '../core/settings.ts';
import { tr, trx } from '../i18n/i18n.ts';
import { effectiveKeybindings, setRecording } from './keys.ts';

const userBindings = () => settings.get<UserBinding[]>('keyboard.bindings') ?? [];
const saveUser = (list: UserBinding[]) => settings.set('keyboard.bindings', list);

function sourceLabel(s: string): string {
  if (s === 'default') return tr('default');
  if (s === 'user') return tr('yours');
  if (s.startsWith('keymap:')) return tr(KEYMAPS[s.slice(7) as KeymapId]?.label ?? s);
  if (s.startsWith('plugin:')) return s.slice(7);
  return s;
}

/** Records one key or a two-key chord; Escape cancels. */
function Recorder(props: { command: string; onDone: () => void }): JSX.Element {
  const [keys, setKeys] = createSignal<string[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  setRecording(true);
  const onKey = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape' && keys().length === 0) {
      props.onDone();
      return;
    }
    const k = eventToKey(e);
    if (!k) return; // a modifier on its own
    clearTimeout(timer);
    // A second key within a second makes a chord ("ctrl+k ctrl+t").
    setKeys((cur) => (cur.length === 1 ? [cur[0] as string, k] : [k]));
  };
  window.addEventListener('keydown', onKey, true);
  onCleanup(() => {
    window.removeEventListener('keydown', onKey, true);
    clearTimeout(timer);
    setRecording(false);
  });
  const key = () => keys().join(' ');
  const conflicts = createMemo(() => (key() ? conflictsFor(effectiveKeybindings(), key(), props.command) : []));
  const save = async () => {
    const list = [...userBindings()];
    // The new key takes over: remove it from the commands it belonged to.
    for (const c of conflicts()) list.push({ key: c.key, command: `-${c.command}` });
    list.push({ key: key(), command: props.command });
    await saveUser(list);
    props.onDone();
  };
  return (
    <div class="kb-recorder" data-recorder>
      <span class="kb-keys">
        {key() ? formatKey(key()) : tr('Press the keys (a second key makes a chord; Esc cancels)')}
      </span>
      <Show when={conflicts().length}>
        <span class="kb-conflict" data-conflict>
          {tr(
            'Also bound to {0}: assigning removes it there.',
            conflicts()
              .map((c) => c.command)
              .join(', '),
          )}
        </span>
      </Show>
      <button type="button" class="btn-primary" disabled={!key()} onClick={() => void save()} data-action="assign">
        {tr('Assign')}
      </button>
      <button type="button" class="btn-ghost" onClick={() => setKeys([])}>
        {tr('Clear')}
      </button>
      <button type="button" class="btn-ghost" onClick={() => props.onDone()}>
        {tr('Cancel')}
      </button>
    </div>
  );
}

export function KeybindingEditor(): JSX.Element {
  const [filter, setFilter] = createSignal('');
  const [recordingFor, setRecordingFor] = createSignal<string | null>(null);
  const [onlyConflicts, setOnlyConflicts] = createSignal(false);
  const byCommand = createMemo(() => {
    const m = new Map<string, Keybinding[]>();
    for (const b of effectiveKeybindings()) m.set(b.command, [...(m.get(b.command) ?? []), b]);
    return m;
  });
  const conflicts = createMemo(() => findConflicts(effectiveKeybindings()));
  const conflicted = createMemo(
    () => new Set(conflicts().flatMap((c) => [c.winner, ...c.losers].map((b) => b.command))),
  );
  const rows = createMemo(() => {
    const q = filter().trim().toLowerCase();
    return commandList()
      .filter((c) => !onlyConflicts() || conflicted().has(c.id))
      .filter((c) => {
        if (!q) return true;
        const keys = (byCommand().get(c.id) ?? []).map((b) => `${formatKey(b.key)} ${b.key}`.toLowerCase()).join(' ');
        return `${tr(c.category ?? '')} ${tr(c.title)} ${c.title} ${c.id} ${keys}`.toLowerCase().includes(q);
      })
      .sort((a, b) => `${tr(a.category ?? '')}${tr(a.title)}`.localeCompare(`${tr(b.category ?? '')}${tr(b.title)}`));
  });
  const hasUser = (id: string) => userBindings().some((u) => u.command === id || u.command === `-${id}`);
  const reset = (id: string) => saveUser(userBindings().filter((u) => u.command !== id && u.command !== `-${id}`));
  const remove = (id: string) =>
    saveUser([...userBindings().filter((u) => u.command !== id), { key: '', command: id }]);
  return (
    <div class="setup panel-scroll keybindings">
      <div class="setup-inner">
        <header class="setup-header">
          <div>
            <h1>{tr('Keyboard Shortcuts')}</h1>
            <p class="muted">
              {trx(
                'Pick a preset, then change any shortcut. Your changes are kept on top of the preset (setting {0}).',
                <code>keyboard.bindings</code>,
              )}
            </p>
          </div>
        </header>
        <div class="row-gap kb-toolbar">
          <label class="field">
            <span>{tr('Keymap')}</span>
            <select
              class="select"
              value={settings.get<string>('keyboard.keymap') ?? 'default'}
              onChange={(e) => void settings.set('keyboard.keymap', e.currentTarget.value)}
              data-field="keymap"
            >
              <For each={Object.entries(KEYMAPS)}>{([id, k]) => <option value={id}>{tr(k.label)}</option>}</For>
            </select>
          </label>
          <label class="field kb-search">
            <span>{tr('Search commands or keys')}</span>
            <input
              class="input"
              value={filter()}
              onInput={(e) => setFilter(e.currentTarget.value)}
              spellcheck={false}
              data-field="kb-search"
            />
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={onlyConflicts()}
              onChange={(e) => setOnlyConflicts(e.currentTarget.checked)}
            />
            {tr('Conflicts only ({0})', conflicts().length)}
          </label>
        </div>
        <table class="pe-table kb-table">
          <thead>
            <tr>
              <th>{tr('Command')}</th>
              <th>{tr('Shortcut')}</th>
              <th>{tr('Source')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(c) => (
                <>
                  <tr data-command={c.id} classList={{ 'kb-has-conflict': conflicted().has(c.id) }}>
                    <td>
                      <div>
                        {c.category ? `${tr(c.category)}: ` : ''}
                        {tr(c.title)}
                      </div>
                      <code class="muted small">{c.id}</code>
                    </td>
                    <td>
                      <For each={byCommand().get(c.id) ?? []}>
                        {(b) => <kbd class="kb-key">{formatKey(b.key)}</kbd>}
                      </For>
                    </td>
                    <td class="muted small">
                      {[...new Set((byCommand().get(c.id) ?? []).map((b) => sourceLabel(b.source)))].join(', ')}
                    </td>
                    <td class="kb-actions">
                      <button
                        type="button"
                        class="btn-ghost"
                        onClick={() => setRecordingFor(c.id)}
                        data-action="change"
                      >
                        {(byCommand().get(c.id) ?? []).length ? tr('Change') : tr('Add')}
                      </button>
                      <Show when={(byCommand().get(c.id) ?? []).length}>
                        <button type="button" class="btn-ghost" onClick={() => void remove(c.id)}>
                          {tr('Remove')}
                        </button>
                      </Show>
                      <Show when={hasUser(c.id)}>
                        <button type="button" class="btn-ghost" onClick={() => void reset(c.id)} data-action="reset">
                          {tr('Reset')}
                        </button>
                      </Show>
                    </td>
                  </tr>
                  <Show when={recordingFor() === c.id}>
                    <tr>
                      <td colSpan={4}>
                        <Recorder command={c.id} onDone={() => setRecordingFor(null)} />
                      </td>
                    </tr>
                  </Show>
                </>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </div>
  );
}
