/**
 * The menu bar in the title bar. Mouse: click a menu, slide to the next one.
 * Keyboard, as in Windows: Alt+letter opens a menu, Alt alone focuses the
 * bar (←/→ move, ↓ or Enter open, Esc leaves), arrows walk the menus.
 */

import { createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { setMenuKeyHandler } from '../workbench/keys.ts';
import { MENUS, mnemonicOf } from '../workbench/menus.ts';
import { Label, PopupMenu, popupKeys } from './Menu.tsx';

export function MenuBar(): JSX.Element {
  const [open, setOpen] = createSignal<{ index: number; keyboard: boolean } | null>(null);
  /** The bar has the keyboard (Alt was pressed): access keys show, ←/→ move. */
  const [barFocus, setBarFocus] = createSignal(false);
  const [barIndex, setBarIndex] = createSignal(0);
  let bar!: HTMLDivElement;
  const buttons: HTMLButtonElement[] = [];
  let altArmed = false;
  const n = MENUS.length;

  const openAt = (index: number, keyboard: boolean) => {
    setBarIndex(index);
    setOpen({ index, keyboard });
  };
  const closeAll = () => {
    setOpen(null);
    setBarFocus(false);
  };

  const onKey = (e: KeyboardEvent): boolean => {
    if (popupKeys(e)) return true;
    const plainAlt = e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey;
    if (e.key === 'Alt' && !e.ctrlKey && !e.metaKey) {
      altArmed = true;
      return false;
    }
    altArmed = false;
    if (barFocus() && !open()) {
      switch (e.key) {
        case 'ArrowLeft':
          setBarIndex((barIndex() - 1 + n) % n);
          return true;
        case 'ArrowRight':
          setBarIndex((barIndex() + 1) % n);
          return true;
        case 'ArrowDown':
        case 'Enter':
        case ' ':
          openAt(barIndex(), true);
          return true;
        case 'Escape':
          setBarFocus(false);
          return true;
      }
      if (!e.ctrlKey && !e.metaKey && e.key.length === 1) {
        const i = MENUS.findIndex((m) => mnemonicOf(tr(m.label)) === e.key.toLowerCase());
        if (i >= 0) openAt(i, true);
        return true;
      }
      setBarFocus(false);
      return false;
    }
    // Alt+F, Alt+E, …: open that menu. (AltGr arrives as Ctrl+Alt and types characters.)
    if (plainAlt && /^Key[A-Z]$/.test(e.code)) {
      const ch = e.code.slice(3).toLowerCase();
      const i = MENUS.findIndex((m) => mnemonicOf(tr(m.label)) === ch);
      if (i >= 0) {
        openAt(i, true);
        return true;
      }
    }
    return false;
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== 'Alt' || !altArmed) return;
    altArmed = false;
    e.preventDefault();
    if (open() || barFocus()) closeAll();
    else {
      setBarIndex(0);
      setBarFocus(true);
    }
  };
  const disarm = () => {
    altArmed = false;
  };
  const blur = () => {
    disarm();
    closeAll();
  };

  onMount(() => {
    setMenuKeyHandler(onKey);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('mousedown', disarm, true);
    window.addEventListener('blur', blur);
  });
  onCleanup(() => {
    setMenuKeyHandler(null);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('mousedown', disarm, true);
    window.removeEventListener('blur', blur);
  });

  const anchor = (i: number) => {
    const r = buttons[i]?.getBoundingClientRect();
    return { x: r ? r.left : 0, y: r ? r.bottom : 0 };
  };

  return (
    <div class="menubar" role="menubar" aria-label={tr('Main menu')} ref={bar}>
      <For each={MENUS}>
        {(m, i) => (
          <button
            ref={(el) => {
              buttons[i()] = el;
            }}
            type="button"
            role="menuitem"
            class="menubar-item"
            classList={{
              open: open()?.index === i(),
              focused: barFocus() && !open() && barIndex() === i(),
            }}
            aria-haspopup="menu"
            aria-expanded={open()?.index === i()}
            data-menu={m.id}
            tabIndex={-1}
            onMouseDown={(e) => {
              e.preventDefault();
              if (open()?.index === i()) closeAll();
              else openAt(i(), false);
            }}
            onClick={(e) => {
              // A click without a press (screen readers, other assistive tech) opens it too.
              if (e.detail !== 0) return;
              if (open()?.index === i()) closeAll();
              else openAt(i(), true);
            }}
            onMouseEnter={() => {
              if (open() && open()?.index !== i()) openAt(i(), false);
            }}
          >
            <Label text={tr(m.label)} underline={barFocus() || !!open()?.keyboard} />
          </button>
        )}
      </For>
      <Show when={open()} keyed>
        {(o) => {
          const menu = MENUS[o.index];
          const at = anchor(o.index);
          return (
            <Show when={menu}>
              {(mm) => (
                <PopupMenu
                  items={mm().items()}
                  x={at.x}
                  y={at.y}
                  keyboard={o.keyboard}
                  owner={bar}
                  label={mm().label.replace(/&/g, '')}
                  onClose={(reason) => {
                    if (reason === 'left') openAt((o.index - 1 + n) % n, true);
                    else if (reason === 'right') openAt((o.index + 1) % n, true);
                    else if (reason === 'escape') {
                      setOpen(null);
                      setBarFocus(true);
                    } else closeAll();
                  }}
                />
              )}
            </Show>
          );
        }}
      </Show>
    </div>
  );
}
