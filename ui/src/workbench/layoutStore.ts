/** Reactive dock layout, persisted (debounced) to the `workbench.layout` setting. */
import { createSignal } from 'solid-js';
import { createStore, reconcile as reconcileStore } from 'solid-js/store';
import * as L from '../core/layout.ts';
import { settings } from '../core/settings.ts';
import { allPanels, forgetPanel, panel } from './panels.ts';

const [layout, setLayout] = createStore<L.LayoutState>(L.emptyLayout());
const [dragging, setDragging] = createSignal<string | null>(null);

export { dragging, layout, setDragging };

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function commit(next: L.LayoutState, persist = true): void {
  setLayout(reconcileStore(next));
  if (!persist) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void settings.set('workbench.layout', JSON.parse(JSON.stringify(layout))), 400);
}

function snapshot(): L.LayoutState {
  return JSON.parse(JSON.stringify(layout)) as L.LayoutState;
}

export const layoutActions = {
  init(saved: unknown): void {
    commit(L.reconcile(saved, allPanels()), false);
  },
  reset(): void {
    commit(L.defaultLayout(allPanels()));
  },
  move(panelId: string, zone: L.ZoneId, index?: number): void {
    commit(L.movePanel(snapshot(), panelId, zone, index));
  },
  reveal(panelId: string): void {
    const p = panel(panelId);
    if (p) commit(L.revealPanel(snapshot(), p));
  },
  activate(zone: L.ZoneId, panelId: string): void {
    const n = snapshot();
    n[zone].active = panelId;
    commit(n);
  },
  close(panelId: string): void {
    commit(L.closePanel(snapshot(), panelId));
  },
  /** Close through the panel's guard (unsaved changes), then let it clean up. */
  async requestClose(panelId: string): Promise<boolean> {
    const p = panel(panelId);
    if (p?.onBeforeClose && !(await p.onBeforeClose())) return false;
    commit(L.closePanel(snapshot(), panelId));
    p?.onClosed?.();
    forgetPanel(panelId);
    return true;
  },
  toggle(zone: L.ZoneId): void {
    commit(L.toggleZone(snapshot(), zone));
  },
  /** Live resize during a drag: no persistence until `endResize`. */
  resize(zone: L.ZoneId, size: number, max: number, persist = false): void {
    commit(L.resizeZone(snapshot(), zone, size, max), persist);
  },
  /** Activity bar: focus a panel, or collapse its zone if it is already showing. */
  toggleActivity(panelId: string): void {
    const zone = L.zoneOf(layout, panelId);
    if (zone && zone !== 'center' && layout[zone].visible && layout[zone].active === panelId) {
      commit(L.toggleZone(snapshot(), zone));
    } else {
      this.reveal(panelId);
    }
  },
};
