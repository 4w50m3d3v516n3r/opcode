import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { run } from '../core/commands.ts';
import { type FsEntry, ipc } from '../core/ipc.ts';
import { settings } from '../core/settings.ts';
import { docState, keyOf } from '../editor/documents.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { PopupMenu } from '../ui/Menu.tsx';
import type { MenuItem } from '../workbench/menus.ts';
import { explorerMenuItems } from './explorerMenu.ts';
import { dirname, onFsChanged, openFile, revealed, workspace } from './workspace.ts';

/** Small coloured file-type badges instead of an icon font. */
function fileBadge(name: string): { text: string; cls: string } {
  const ext = name.includes('.') ? (name.split('.').pop() as string) : '';
  if (['asm', 'inc', 'nasm'].includes(ext.toLowerCase())) return { text: 'asm', cls: 'b-asm' };
  if (ext === 's' || ext === 'S') return { text: ext === 'S' ? 'S' : 's', cls: 'b-gas' };
  if (['c', 'h'].includes(ext)) return { text: ext, cls: 'b-c' };
  if (['cpp', 'cc', 'cxx', 'hpp', 'hh', 'hxx'].includes(ext)) return { text: '++', cls: 'b-cpp' };
  if (name === 'CMakeLists.txt' || ext === 'cmake') return { text: 'cm', cls: 'b-cmake' };
  if (ext === 'json') return { text: '{}', cls: 'b-json' };
  if (ext === 'md') return { text: 'md', cls: 'b-md' };
  return { text: '', cls: 'b-file' };
}

interface TreeState {
  children: Record<string, FsEntry[] | undefined>;
  expanded: Record<string, boolean>;
}

export function Explorer(): JSX.Element {
  const [tree, setTree] = createStore<TreeState>({ children: {}, expanded: {} });
  const [selected, setSelected] = createSignal<string | null>(null);
  const excluded = () => new Set((settings.get<string[]>('files.exclude') ?? []).map((s) => s.toLowerCase()));

  /** Normalised key → real path of every directory we have listed. */
  const loaded = new Map<string, string>();

  async function load(dir: string): Promise<void> {
    loaded.set(keyOf(dir), dir);
    try {
      const entries = await ipc.fsList(dir);
      setTree('children', keyOf(dir), entries);
    } catch {
      setTree('children', keyOf(dir), []);
    }
  }

  async function toggle(dir: string): Promise<void> {
    const k = keyOf(dir);
    const open = !tree.expanded[k];
    setTree('expanded', k, open);
    if (open && !tree.children[k]) await load(dir);
  }

  createEffect(
    on(
      () => workspace()?.root,
      (root) => {
        loaded.clear();
        setTree({ children: {}, expanded: {} });
        if (root) void load(root);
      },
    ),
  );

  /** Open the folders above `path`, then select it. */
  async function reveal(path: string): Promise<void> {
    const root = workspace()?.root;
    if (!root || !keyOf(path).startsWith(keyOf(`${root}\\`))) return;
    const dirs: string[] = [];
    for (let d = dirname(path); keyOf(d) !== keyOf(root); d = dirname(d)) dirs.unshift(d);
    await load(root);
    for (const d of dirs) {
      await load(d);
      setTree('expanded', keyOf(d), true);
    }
    const row = visible().find((r) => keyOf(r.entry.path) === keyOf(path));
    if (!row) return;
    setSelected(row.entry.path);
    document.getElementById(`ex-${keyOf(path)}`)?.scrollIntoView({ block: 'nearest' });
  }
  createEffect(
    on(
      revealed,
      (path) => {
        if (path) void reveal(path);
      },
      { defer: true },
    ),
  );

  onMount(() => {
    const off = onFsChanged((paths) => {
      // Re-list every loaded directory that contains a changed path.
      const dirs = new Set(paths.map((p) => keyOf(dirname(p))));
      for (const [k, real] of loaded) if (dirs.has(k)) void load(real);
    });
    onCleanup(off);
  });

  const visible = () => {
    const root = workspace()?.root;
    if (!root) return [];
    const rows: { entry: FsEntry; depth: number }[] = [];
    const walk = (dir: string, depth: number) => {
      for (const e of tree.children[keyOf(dir)] ?? []) {
        if (excluded().has(e.name.toLowerCase())) continue;
        rows.push({ entry: e, depth });
        if (e.kind === 'dir' && tree.expanded[keyOf(e.path)]) walk(e.path, depth + 1);
      }
    };
    walk(root, 0);
    return rows;
  };

  const activate = (e: FsEntry) => {
    setSelected(e.path);
    if (e.kind === 'dir') void toggle(e.path);
    else void openFile(e.path);
  };

  const [menu, setMenu] = createSignal<{ items: MenuItem[]; x: number; y: number; keyboard: boolean } | null>(null);
  let treeEl: HTMLDivElement | undefined;

  /** The menu of `entry`, or of the open folder (a click below the files). */
  const showMenu = (entry: FsEntry | undefined, at?: { x: number; y: number }) => {
    const root = workspace()?.root;
    if (!root) return;
    setMenu(null);
    if (entry) setSelected(entry.path);
    const row = entry && document.getElementById(`ex-${keyOf(entry.path)}`);
    const r = (row ?? treeEl)?.getBoundingClientRect();
    const point = at ?? { x: (r?.left ?? 0) + 24, y: row && r ? r.bottom : (r?.top ?? 0) };
    setMenu({ items: explorerMenuItems(root, entry), ...point, keyboard: !at });
  };

  const onKey = (ev: KeyboardEvent) => {
    const rows = visible();
    const i = rows.findIndex((r) => r.entry.path === selected());
    const cur = rows[i]?.entry;
    const move = (d: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i + d))];
      if (next) {
        setSelected(next.entry.path);
        document.getElementById(`ex-${keyOf(next.entry.path)}`)?.scrollIntoView({ block: 'nearest' });
      }
    };
    if (ev.key === 'ArrowDown') move(1);
    else if (ev.key === 'ArrowUp') move(-1);
    else if (ev.key === 'ArrowRight' && cur?.kind === 'dir' && !tree.expanded[keyOf(cur.path)]) void toggle(cur.path);
    else if (ev.key === 'ArrowLeft' && cur?.kind === 'dir' && tree.expanded[keyOf(cur.path)]) void toggle(cur.path);
    else if (ev.key === 'Enter' && cur) activate(cur);
    else if (ev.key === 'F2' && cur) void run('file.rename', { path: cur.path });
    else if (ev.key === 'Delete' && cur) void run('file.delete', { path: cur.path });
    else if (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey)) showMenu(cur);
    else return;
    ev.preventDefault();
  };

  return (
    <div class="explorer">
      <Show
        when={workspace()}
        fallback={
          <div class="placeholder">
            <Icon name="folder" size={28} />
            <h3>{tr('No folder open')}</h3>
            <p>{tr('Open a folder to browse and edit its files.')}</p>
            <button type="button" class="btn-primary" onClick={() => run('file.openFolder')}>
              {tr('Open Folder…')}
            </button>
          </div>
        }
      >
        {(w) => (
          <>
            <div class="panel-toolbar">
              <span class="panel-caption" title={w().root}>
                {w().name}
              </span>
              <button
                type="button"
                class="icon-btn"
                title={tr('New File')}
                aria-label={tr('New File')}
                onClick={() => run('file.newFile')}
              >
                <Icon name="newFile" size={14} />
              </button>
              <button
                type="button"
                class="icon-btn"
                title={tr('New Folder')}
                aria-label={tr('New Folder')}
                onClick={() => run('file.newFolder')}
              >
                <Icon name="folder" size={14} />
              </button>
              <button
                type="button"
                class="icon-btn"
                title={tr('Collapse All')}
                aria-label={tr('Collapse All')}
                onClick={() => setTree('expanded', reconcile({}))}
              >
                <Icon name="chevronDown" size={14} />
              </button>
            </div>
            <div
              ref={treeEl}
              class="tree"
              role="tree"
              tabIndex={0}
              onKeyDown={onKey}
              onContextMenu={(ev) => {
                ev.preventDefault();
                showMenu(undefined, { x: ev.clientX, y: ev.clientY });
              }}
              aria-label={tr('Files')}
              aria-activedescendant={selected() ? `ex-${keyOf(selected() as string)}` : undefined}
            >
              <For each={visible()}>
                {(row) => {
                  const e = row.entry;
                  const badge = fileBadge(e.name);
                  const k = keyOf(e.path);
                  return (
                    // biome-ignore lint/a11y/useFocusableInteractive: rows are managed by the focusable tree (aria-activedescendant)
                    // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard handling lives on the tree container
                    <div
                      id={`ex-${k}`}
                      aria-selected={selected() === e.path}
                      class="tree-row"
                      classList={{
                        selected: selected() === e.path,
                        active: activeDoc()?.path.toLowerCase() === e.path.toLowerCase(),
                        dirty: !!docState.dirty[k],
                      }}
                      role="treeitem"
                      aria-expanded={e.kind === 'dir' ? !!tree.expanded[k] : undefined}
                      aria-level={row.depth + 1}
                      style={{ 'padding-left': `${10 + row.depth * 14}px` }}
                      onClick={() => activate(e)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        showMenu(e, { x: ev.clientX, y: ev.clientY });
                      }}
                      title={e.path}
                    >
                      {e.kind === 'dir' ? (
                        <span class="tree-twisty" classList={{ open: !!tree.expanded[k] }}>
                          <Icon name="chevronDown" size={12} />
                        </span>
                      ) : (
                        <span class={`file-badge ${badge.cls}`}>{badge.text}</span>
                      )}
                      <span class="tree-name">{e.name}</span>
                    </div>
                  );
                }}
              </For>
            </div>
            <Show when={menu()} keyed>
              {(m) => (
                <PopupMenu
                  items={m.items}
                  x={m.x}
                  y={m.y}
                  keyboard={m.keyboard}
                  label={tr('Explorer')}
                  onClose={(reason) => {
                    if (reason !== 'left' && reason !== 'right') setMenu(null);
                  }}
                />
              )}
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
