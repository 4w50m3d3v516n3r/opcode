/**
 * The editor's context menu (Monaco's is off): right-click, the Menu key or
 * Shift+F10. It is the same popup as the menu bar's, so it has submenus, the
 * keymap's shortcuts and access keys, and the editor keeps its selection.
 */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createSignal, type JSX, onMount, Show } from 'solid-js';
import { docForModel } from '../editor/documents.ts';
import { onEditorCreated } from '../editor/editorHost.ts';
import { loadMonaco } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { cursorContext } from '../refactor/context.ts';
import { canRename } from '../refactor/refactor.ts';
import { editorMenuItems } from '../workbench/editorMenu.ts';
import type { MenuItem } from '../workbench/menus.ts';
import { PopupMenu } from './Menu.tsx';

interface Open {
  items: MenuItem[];
  x: number;
  y: number;
  keyboard: boolean;
}

export function EditorMenu(): JSX.Element {
  const [open, setOpen] = createSignal<Open | null>(null);
  /** Each request; an answer for an older one is dropped. */
  let request = 0;

  const close = () => {
    request++;
    setOpen(null);
  };

  const show = async (ed: Monaco.editor.ICodeEditor, at?: { x: number; y: number }) => {
    close();
    const mine = request;
    const model = ed.getModel();
    const doc = model ? docForModel(model) : undefined;
    const sel = ed.getSelection();
    if (!doc || !sel) return;
    let point = at;
    if (!point) {
      ed.revealPosition(sel.getPosition());
      const c = ed.getScrolledVisiblePosition(sel.getPosition());
      const r = ed.getDomNode()?.getBoundingClientRect();
      if (!c || !r) return;
      point = { x: r.left + c.left, y: r.top + c.top + c.height };
    }
    const context = await cursorContext(doc, sel);
    if (mine !== request || ed.getModel() !== model) return;
    setOpen({ items: editorMenuItems(context, canRename(doc)), ...point, keyboard: !at });
  };

  onMount(() => {
    onEditorCreated(async (ed) => {
      const m = await loadMonaco();
      const T = m.editor.MouseTargetType;
      ed.onContextMenu((e) => {
        const type = e.target.type;
        if (type !== T.CONTENT_TEXT && type !== T.CONTENT_EMPTY && type !== T.TEXTAREA) return;
        e.event.preventDefault();
        e.event.stopPropagation();
        // The menu is about what was clicked; a click in a selection keeps it.
        const p = e.target.position;
        if (p && type !== T.TEXTAREA && !ed.getSelections()?.some((s) => s.containsPosition(p))) ed.setPosition(p);
        ed.focus();
        const { clientX: x, clientY: y } = e.event.browserEvent;
        void show(ed, type === T.TEXTAREA ? undefined : { x, y });
      });
      ed.onKeyDown((e) => {
        const menuKey = e.keyCode === m.KeyCode.ContextMenu;
        if (!menuKey && !(e.keyCode === m.KeyCode.F10 && e.shiftKey && !e.ctrlKey && !e.altKey)) return;
        e.preventDefault();
        e.stopPropagation();
        void show(ed);
      });
      ed.onDidScrollChange(close);
      ed.onDidChangeModel(close);
    });
  });

  return (
    <Show when={open()} keyed>
      {(o) => (
        <PopupMenu
          items={o.items}
          x={o.x}
          y={o.y}
          keyboard={o.keyboard}
          label={tr('Editor')}
          onClose={(reason) => {
            // Left and right walk the menu bar; here there is nowhere to go.
            if (reason !== 'left' && reason !== 'right') close();
          }}
        />
      )}
    </Show>
  );
}
