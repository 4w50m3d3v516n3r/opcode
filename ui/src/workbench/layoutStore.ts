/**
 * Reactive dock layout, persisted (debounced) to settings. Like Visual Studio
 * there are two layouts: the design layout (`workbench.layout`) and the debug
 * layout (`workbench.layoutDebug`). Starting to debug switches to the debug
 * layout, stopping switches back; each remembers how the user arranged it.
 * The open documents are shared by both.
 */
import { createSignal } from 'solid-js';
import { createStore, reconcile as reconcileStore } from 'solid-js/store';
import * as L from '../core/layout.ts';
import { settings } from '../core/settings.ts';
import { allPanels, forgetPanel, panel } from './panels.ts';

export type LayoutMode = 'design' | 'debug';

const [layout, setLayout] = createStore<L.LayoutState>(L.emptyLayout());
const [dragging, setDragging] = createSignal<string | null>(null);
const [mode, setMode] = createSignal<LayoutMode>('design');

export { dragging, layout, mode as layoutMode, setDragging };

const KEY: Record<LayoutMode, string> = { design: 'workbench.layout', debug: 'workbench.layoutDebug' };

/** The layout of the mode that is not showing (kept while the other one is). */
let parked: L.LayoutState | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function save(): void {
  clearTimeout(saveTimer);
  const m = mode();
  saveTimer = setTimeout(() => void settings.set(KEY[m], plain(layout)), 400);
}

function commit(next: L.LayoutState, persist = true): void {
  setLayout(reconcileStore(next));
  if (persist) save();
}

function snapshot(): L.LayoutState {
  return plain(layout) as L.LayoutState;
}

function savedDebugLayout(design: L.LayoutState): L.LayoutState {
  const saved = settings.get<unknown>(KEY.debug);
  const empty = !saved || typeof saved !== 'object' || Object.keys(saved as object).length === 0;
  return empty ? L.defaultDebugLayout(design, allPanels()) : L.reconcile(saved, allPanels(), 'debug');
}

export const layoutActions = {
  init(saved: unknown): void {
    setMode('design');
    commit(L.reconcile(saved, allPanels()), false);
  },
  /** Back to the default arrangement of the layout showing now. */
  reset(): void {
    const center = snapshot().center;
    if (mode() === 'debug') {
      const design = parked ?? L.defaultLayout(allPanels());
      commit(L.withCenter(L.defaultDebugLayout(L.defaultLayout(allPanels()), allPanels()), center, design.known));
    } else {
      commit(L.withCenter(L.defaultLayout(allPanels()), center));
    }
  },
  /** Switch between the design and the debug layout (debugging starts or ends). */
  setMode(next: LayoutMode): void {
    if (next === mode()) return;
    clearTimeout(saveTimer);
    const current = snapshot();
    void settings.set(KEY[mode()], plain(current));
    let target: L.LayoutState;
    if (next === 'debug') {
      parked = current;
      target = savedDebugLayout(current);
    } else {
      target = parked ?? L.reconcile(settings.get(KEY.design), allPanels());
      parked = null;
    }
    setMode(next);
    commit(L.withCenter(target, current.center, current.known), false);
  },
  move(panelId: string, target: L.DockTarget | L.ZoneId): void {
    commit(L.movePanel(snapshot(), panelId, target, panel(panelId)));
  },
  reveal(panelId: string): void {
    const p = panel(panelId);
    if (p) commit(L.revealPanel(snapshot(), p, mode()));
  },
  activate(panelId: string): void {
    commit(L.activate(snapshot(), panelId));
  },
  close(panelId: string): void {
    commit(L.closePanel(snapshot(), panelId));
  },
  /** Close a document through its guard (unsaved changes), or hide a tool window. */
  async requestClose(panelId: string): Promise<boolean> {
    const p = panel(panelId);
    if (p?.onBeforeClose && !(await p.onBeforeClose())) return false;
    commit(L.closePanel(snapshot(), panelId));
    if (p?.closable) {
      p.onClosed?.();
      forgetPanel(panelId);
    }
    return true;
  },
  toggle(zone: L.ZoneId): void {
    commit(L.toggleZone(snapshot(), zone));
  },
  /** Live resize during a drag: no persistence until the drag ends. */
  resize(zone: L.ZoneId, size: number, max: number, persist = false): void {
    commit(L.resizeZone(snapshot(), zone, size, max), persist);
  },
  resizeGroups(zone: L.ZoneId, weights: number[], persist = false): void {
    commit(L.resizeGroups(snapshot(), zone, weights), persist);
  },
  /** Show a tool window, or hide it if it is the one showing (View menu toggles). */
  toggleWindow(panelId: string): void {
    if (L.isShowing(layout, panelId) && panel(panelId)?.defaultZone !== 'center') this.close(panelId);
    else this.reveal(panelId);
  },
};
