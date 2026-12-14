/**
 * Dragging a dock tab, with the mouse events themselves instead of the
 * browser's drag and drop: on Windows that goes through the system, where the
 * window's own file-drop target refuses everything the page drags.
 */
import { createSignal } from 'solid-js';
import type { DockTarget, ZoneId } from '../core/layout.ts';
import { dragging, layout, layoutActions, setDragging } from '../workbench/layoutStore.ts';

export type DropTarget =
  /** A button of the dock guide: a group of its own in that dock. */
  | { kind: 'guide'; zone: ZoneId }
  /** Between the tabs of a group, before tab `index`. */
  | { kind: 'tab'; zone: ZoneId; group: string; index: number }
  /** On a window of a dock: next to it, as the last tab. */
  | { kind: 'group'; zone: ZoneId; group: string };

const [dropTarget, setDropTarget] = createSignal<DropTarget | null>(null, {
  equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
});
const [dragPoint, setDragPoint] = createSignal({ x: 0, y: 0 });

export { dragPoint, dropTarget };

/** The mouse moves this far before a press on a tab is a drag. */
const THRESHOLD = 5;

function targetAt(x: number, y: number, id: string): DropTarget | null {
  const el = document.elementFromPoint(x, y);
  const guide = el?.closest<HTMLElement>('[data-guide]');
  if (guide) return { kind: 'guide', zone: guide.dataset.guide as ZoneId };
  const group = el?.closest<HTMLElement>('[data-group]');
  const zone = el?.closest<HTMLElement>('[data-zone]')?.dataset.zone as ZoneId | undefined;
  if (!group || !zone) return null;
  const name = group.dataset.group as string;
  if (el?.closest('.dock-tabs')) {
    const tabs = [...group.querySelectorAll<HTMLElement>('[data-tab]')];
    const i = tabs.findIndex((t) => {
      const r = t.getBoundingClientRect();
      return x < r.left + r.width / 2;
    });
    return { kind: 'tab', zone, group: name, index: i < 0 ? tabs.length : i };
  }
  // The documents have the guide for this; and a window dropped where it is stays.
  if (zone === 'center' || layout[zone].groups.find((g) => g.id === name)?.panels.includes(id)) return null;
  return { kind: 'group', zone, group: name };
}

function dockTarget(t: DropTarget): DockTarget {
  if (t.kind === 'guide') return { zone: t.zone, newGroup: true };
  return t.kind === 'tab' ? { zone: t.zone, group: t.group, index: t.index } : { zone: t.zone, group: t.group };
}

/** A press on the tab of panel `id`: the start of a drag, if the mouse moves. */
export function pressTab(e: PointerEvent, id: string): void {
  if (e.button !== 0) return;
  const tab = e.currentTarget as HTMLElement;
  const start = { x: e.clientX, y: e.clientY };
  // All events come to the tab, also over a plugin's frame or outside the window.
  tab.setPointerCapture(e.pointerId);

  const move = (m: PointerEvent) => {
    if (!(m.buttons & 1)) return end(); // let go outside the window
    if (!dragging()) {
      if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < THRESHOLD) return;
      setDragging(id);
      window.addEventListener('keydown', key, true);
    }
    setDragPoint({ x: m.clientX, y: m.clientY });
    setDropTarget(targetAt(m.clientX, m.clientY, id));
  };
  const key = (k: KeyboardEvent) => {
    if (k.key !== 'Escape') return;
    k.preventDefault();
    k.stopPropagation();
    end();
  };
  const up = (u: PointerEvent) => {
    const t = dragging() ? targetAt(u.clientX, u.clientY, id) : null;
    end();
    if (t) layoutActions.move(id, dockTarget(t));
  };
  // The browser may take the capture back in the middle of a drag; the window
  // still gets the events then. It is over when the button is up.
  const lost = (l: PointerEvent) => {
    if (!(l.buttons & 1)) end();
  };
  const end = () => {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', end, true);
    tab.removeEventListener('lostpointercapture', lost);
    window.removeEventListener('keydown', key, true);
    if (tab.hasPointerCapture(e.pointerId)) tab.releasePointerCapture(e.pointerId);
    setDropTarget(null);
    setDragging(null);
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', end, true);
  tab.addEventListener('lostpointercapture', lost);
}
