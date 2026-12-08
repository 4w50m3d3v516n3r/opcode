/**
 * Popup menus (the menu bar's drop-downs, toolbar drop-downs): nested
 * submenus, check and radio marks, shortcuts, access keys, and the Windows
 * keyboard model (arrows, Enter, Escape, letters). Focus stays where it was
 * (the editor keeps its selection); keys come through the global key hook.
 */
import { createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { Portal } from 'solid-js/web';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { keyFor } from '../workbench/keys.ts';
import { type CommandItem, type MenuItem, mnemonicOf, plainLabel, type SubmenuItem } from '../workbench/menus.ts';
import { Icon } from './Icon.tsx';

export type CloseReason = 'run' | 'escape' | 'outside' | 'left' | 'right';

/** Keys for the open popup, if any (the menu bar asks first). */
let popupKeyHandler: ((e: KeyboardEvent) => boolean) | null = null;
export function popupKeys(e: KeyboardEvent): boolean {
  return popupKeyHandler?.(e) ?? false;
}

/** A label with its access key underlined (when `underline`). */
export function Label(props: { text: string; underline?: boolean }): JSX.Element {
  const parts = () => {
    const out: JSX.Element[] = [];
    const s = props.text;
    let buf = '';
    let done = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i] as string;
      if (c === '&' && s[i + 1] === '&') {
        buf += '&';
        i++;
      } else if (c === '&' && !done && i + 1 < s.length) {
        out.push(buf);
        buf = '';
        out.push(props.underline ? <u>{s[i + 1]}</u> : (s[i + 1] as string));
        done = true;
        i++;
      } else buf += c;
    }
    out.push(buf);
    return out;
  };
  return <>{parts()}</>;
}

const isEnabled = (it: MenuItem) => it.kind !== 'separator' && (it.enabled?.() ?? true);
const selectable = (it: MenuItem | undefined) => !!it && it.kind !== 'separator';

function shortcut(it: CommandItem): string {
  const k = keyFor(it.keyCommand ?? it.command, it.keyCommand ? undefined : it.args) ?? it.key;
  return k ? formatKey(k) : '';
}

interface Level {
  items: MenuItem[];
  x: number;
  y: number;
  /** Left edge of the parent item, for flipping a submenu left. */
  parentLeft?: number;
}

export function PopupMenu(props: {
  items: MenuItem[];
  x: number;
  y: number;
  /** Opened from the keyboard: highlight the first item and underline access keys. */
  keyboard?: boolean;
  /** Clicks here do not count as outside (the menu bar's own buttons). */
  owner?: HTMLElement;
  label?: string;
  onClose: (reason: CloseReason) => void;
}): JSX.Element {
  const first = (items: MenuItem[]) => items.findIndex(selectable);
  const [levels, setLevels] = createSignal<Level[]>([{ items: props.items, x: props.x, y: props.y }]);
  const [hi, setHi] = createStore<number[]>([props.keyboard ? first(props.items) : -1]);
  const popups: HTMLDivElement[] = [];
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;

  const itemEl = (level: number, index: number) =>
    popups[level]?.querySelector<HTMLElement>(`[data-index="${index}"]`) ?? undefined;

  const truncate = (depth: number) => {
    if (levels().length > depth) {
      setLevels(levels().slice(0, depth));
      setHi(hi.slice(0, depth));
    }
  };

  const openSub = (level: number, index: number, keyboard: boolean) => {
    const it = levels()[level]?.items[index] as SubmenuItem | undefined;
    const el = itemEl(level, index);
    if (it?.kind !== 'submenu' || !isEnabled(it) || !el) return;
    const r = el.getBoundingClientRect();
    const items = it.items();
    truncate(level + 1);
    setLevels([...levels(), { items, x: r.right - 2, y: r.top - 5, parentLeft: r.left + 2 }]);
    setHi(level + 1, keyboard ? first(items) : -1);
  };

  const activate = (level: number, index: number, keyboard: boolean) => {
    const it = levels()[level]?.items[index];
    if (!it || it.kind === 'separator' || !isEnabled(it)) return;
    if (it.kind === 'submenu') {
      openSub(level, index, keyboard);
      return;
    }
    props.onClose('run');
    void run(it.command, it.args);
  };

  const move = (d: number) => {
    const level = levels().length - 1;
    const items = levels()[level]?.items ?? [];
    if (!items.some(selectable)) return;
    let i = hi[level] ?? -1;
    for (let n = 0; n < items.length; n++) {
      i = (i + d + items.length) % items.length;
      if (selectable(items[i])) break;
    }
    setHi(level, i);
  };

  const onKey = (e: KeyboardEvent): boolean => {
    const level = levels().length - 1;
    const items = levels()[level]?.items ?? [];
    const cur = hi[level] ?? -1;
    switch (e.key) {
      case 'ArrowDown':
        move(1);
        return true;
      case 'ArrowUp':
        move(-1);
        return true;
      case 'Home':
        setHi(level, -1);
        move(1);
        return true;
      case 'End':
        setHi(level, 0);
        move(-1);
        return true;
      case 'ArrowRight': {
        const it = items[cur];
        if (it?.kind === 'submenu' && isEnabled(it)) openSub(level, cur, true);
        else props.onClose('right');
        return true;
      }
      case 'ArrowLeft':
        if (level > 0) truncate(level);
        else props.onClose('left');
        return true;
      case 'Escape':
        if (level > 0) truncate(level);
        else props.onClose('escape');
        return true;
      case 'Enter':
      case ' ':
        if (cur >= 0) activate(level, cur, true);
        return true;
      case 'Tab':
        props.onClose('outside');
        return true;
    }
    if (e.key === 'Alt' || e.key === 'Shift' || e.key === 'Control') return false;
    if (e.ctrlKey || e.metaKey || e.key.length !== 1) {
      // A shortcut (F5, Ctrl+S, …) closes the menu and still runs.
      props.onClose('outside');
      return false;
    }
    const ch = e.key.toLowerCase();
    let match = items.findIndex((it) => it.kind !== 'separator' && mnemonicOf(it.label) === ch && isEnabled(it));
    if (match < 0)
      match = items.findIndex(
        (it) => it.kind !== 'separator' && plainLabel(it.label).toLowerCase().startsWith(ch) && isEnabled(it),
      );
    if (match >= 0) {
      setHi(level, match);
      activate(level, match, true);
    }
    return true;
  };

  const outside = (e: MouseEvent) => {
    const t = e.target as Node;
    if (popups.some((p) => p?.contains(t)) || props.owner?.contains(t)) return;
    props.onClose('outside');
  };
  const blur = () => props.onClose('outside');

  onMount(() => {
    popupKeyHandler = onKey;
    document.addEventListener('mousedown', outside, true);
    window.addEventListener('blur', blur);
    window.addEventListener('resize', blur);
  });
  onCleanup(() => {
    if (popupKeyHandler === onKey) popupKeyHandler = null;
    clearTimeout(hoverTimer);
    document.removeEventListener('mousedown', outside, true);
    window.removeEventListener('blur', blur);
    window.removeEventListener('resize', blur);
  });

  /** Keep a popup on screen: flip a submenu left, push a menu up or left. */
  const keepOnScreen = (el: HTMLDivElement, lv: Level) => {
    requestAnimationFrame(() => {
      const r = el.getBoundingClientRect();
      if (r.right > window.innerWidth - 2) {
        const left = lv.parentLeft !== undefined ? lv.parentLeft - r.width : window.innerWidth - r.width - 2;
        el.style.left = `${Math.max(2, left)}px`;
      }
      if (r.bottom > window.innerHeight - 2) el.style.top = `${Math.max(2, window.innerHeight - r.height - 2)}px`;
    });
  };

  return (
    <Portal>
      <For each={levels()}>
        {(lv, li) => (
          <div
            class="menu-popup"
            role="menu"
            aria-label={li() === 0 ? props.label : undefined}
            style={{ left: `${lv.x}px`, top: `${lv.y}px` }}
            ref={(el) => {
              popups[li()] = el;
              keepOnScreen(el, lv);
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <For each={lv.items}>
              {(it, i) => {
                if (it.kind === 'separator') return <div class="menu-sep" role="separator" />;
                const checkable = it.kind !== 'submenu' && !!it.checked;
                const role = checkable
                  ? (it as CommandItem).radio
                    ? 'menuitemradio'
                    : 'menuitemcheckbox'
                  : 'menuitem';
                const checked = () => (it.kind !== 'submenu' ? !!it.checked?.() : false);
                // The role varies (menuitem, -checkbox, -radio), so its ARIA state goes in as a spread.
                const aria = () => ({
                  'aria-disabled': !isEnabled(it),
                  'aria-checked': checkable ? checked() : undefined,
                  'aria-haspopup': it.kind === 'submenu' ? ('menu' as const) : undefined,
                });
                return (
                  // biome-ignore lint/a11y/noStaticElementInteractions: a menu item (role set below); the keyboard drives menus through the key hook
                  <div
                    class="menu-item"
                    classList={{ hi: hi[li()] === i(), disabled: !isEnabled(it) }}
                    role={role}
                    {...aria()}
                    data-index={i()}
                    data-command={it.kind !== 'submenu' ? it.command : undefined}
                    onMouseEnter={() => {
                      setHi(li(), i());
                      clearTimeout(hoverTimer);
                      const level = li();
                      const index = i();
                      if (it.kind === 'submenu') hoverTimer = setTimeout(() => openSub(level, index, false), 180);
                      else hoverTimer = setTimeout(() => truncate(level + 1), 180);
                    }}
                    onClick={() => {
                      clearTimeout(hoverTimer);
                      activate(li(), i(), false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') activate(li(), i(), true);
                    }}
                  >
                    <span class="menu-check">
                      <Show when={checked()}>
                        <Show when={(it as CommandItem).radio} fallback={<Icon name="check" size={14} />}>
                          <span class="menu-radio" />
                        </Show>
                      </Show>
                    </span>
                    <span class="menu-label">
                      <Label text={it.label} underline={props.keyboard} />
                    </span>
                    <span class="menu-key">{it.kind !== 'submenu' ? shortcut(it) : ''}</span>
                    <span class="menu-arrow">
                      <Show when={it.kind === 'submenu'}>
                        <Icon name="chevronRight" size={12} />
                      </Show>
                    </span>
                  </div>
                );
              }}
            </For>
          </div>
        )}
      </For>
    </Portal>
  );
}

/** A toolbar button with a drop-down menu. */
export function DropdownButton(props: {
  label: string;
  items: () => MenuItem[];
  class?: string;
  id?: string;
  disabled?: boolean;
  children: JSX.Element;
}): JSX.Element {
  const [at, setAt] = createSignal<{ x: number; y: number } | null>(null);
  let btn!: HTMLButtonElement;
  return (
    <>
      <button
        ref={btn}
        type="button"
        class={props.class ?? 'tbar-btn'}
        classList={{ on: !!at() }}
        title={props.label}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={!!at()}
        disabled={props.disabled}
        data-action={props.id}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (at()) return setAt(null);
          const r = btn.getBoundingClientRect();
          setAt({ x: r.left, y: r.bottom + 2 });
        }}
      >
        {props.children}
      </button>
      <Show when={at()}>
        {(p) => (
          <PopupMenu
            items={props.items()}
            x={p().x}
            y={p().y}
            owner={btn}
            label={props.label}
            onClose={(reason) => {
              if (reason !== 'left' && reason !== 'right') setAt(null);
            }}
          />
        )}
      </Show>
    </>
  );
}
