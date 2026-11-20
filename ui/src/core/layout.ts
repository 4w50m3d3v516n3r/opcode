/**
 * Dock layout model: four zones holding tabbed panels. Pure functions over a
 * serializable state; the Solid store and persistence live in workbench code.
 */

export type ZoneId = 'left' | 'center' | 'right' | 'bottom';
export const ZONES: readonly ZoneId[] = ['left', 'center', 'right', 'bottom'];

export interface ZoneState {
  panels: string[];
  active: string | null;
  /** Width (left/right) or height (bottom) in px. Ignored for center. */
  size: number;
  visible: boolean;
}

export type LayoutState = Record<ZoneId, ZoneState>;

export interface PanelInfo {
  id: string;
  defaultZone: ZoneId;
  /** Center panels open on demand; closing removes them from the layout. */
  closable?: boolean;
  /** Start in the layout (otherwise it appears only when opened). */
  openByDefault?: boolean;
}

export const MIN_SIZE = 160;
const DEFAULT_SIZES: Record<ZoneId, number> = { left: 280, center: 0, right: 320, bottom: 240 };

export function emptyLayout(): LayoutState {
  const z = (zone: ZoneId, visible: boolean): ZoneState => ({
    panels: [],
    active: null,
    size: DEFAULT_SIZES[zone],
    visible,
  });
  return { left: z('left', true), center: z('center', true), right: z('right', false), bottom: z('bottom', true) };
}

export function defaultLayout(panels: readonly PanelInfo[]): LayoutState {
  let s = emptyLayout();
  for (const p of panels) if (p.openByDefault !== false) s = addPanel(s, p.id, p.defaultZone, false);
  for (const zone of ZONES) s[zone].active = s[zone].panels[0] ?? null;
  s.right.visible = s.right.panels.length > 0 && s.right.visible;
  return s;
}

function clone(s: LayoutState): LayoutState {
  return {
    left: { ...s.left, panels: [...s.left.panels] },
    center: { ...s.center, panels: [...s.center.panels] },
    right: { ...s.right, panels: [...s.right.panels] },
    bottom: { ...s.bottom, panels: [...s.bottom.panels] },
  };
}

export function zoneOf(s: LayoutState, panel: string): ZoneId | null {
  return ZONES.find((z) => s[z].panels.includes(panel)) ?? null;
}

function addPanel(s: LayoutState, panel: string, zone: ZoneId, activate: boolean, index?: number): LayoutState {
  const n = clone(s);
  const list = n[zone].panels;
  const at = index === undefined ? list.length : Math.max(0, Math.min(index, list.length));
  list.splice(at, 0, panel);
  if (activate || !n[zone].active) n[zone].active = panel;
  return n;
}

function removePanel(s: LayoutState, panel: string): LayoutState {
  const zone = zoneOf(s, panel);
  if (!zone) return s;
  const n = clone(s);
  const list = n[zone].panels;
  const i = list.indexOf(panel);
  list.splice(i, 1);
  if (n[zone].active === panel) n[zone].active = list[Math.min(i, list.length - 1)] ?? null;
  return n;
}

/** Move a panel to a zone (optionally at a tab index), activate and show it. */
export function movePanel(s: LayoutState, panel: string, zone: ZoneId, index?: number): LayoutState {
  const from = zoneOf(s, panel);
  let adjusted = index;
  if (from === zone && index !== undefined && s[zone].panels.indexOf(panel) < index) adjusted = index - 1;
  const n = addPanel(removePanel(s, panel), panel, zone, true, adjusted);
  n[zone].visible = true;
  return n;
}

/** Show and activate a panel. Opens it in its default zone if not in the layout. */
export function revealPanel(s: LayoutState, panel: PanelInfo): LayoutState {
  const zone = zoneOf(s, panel.id);
  if (!zone) return movePanel(s, panel.id, panel.defaultZone);
  const n = clone(s);
  n[zone].active = panel.id;
  n[zone].visible = true;
  return n;
}

export function closePanel(s: LayoutState, panel: string): LayoutState {
  return removePanel(s, panel);
}

export function toggleZone(s: LayoutState, zone: ZoneId): LayoutState {
  if (zone === 'center') return s;
  const n = clone(s);
  n[zone].visible = !n[zone].visible && n[zone].panels.length > 0;
  return n;
}

export function resizeZone(s: LayoutState, zone: ZoneId, size: number, max: number): LayoutState {
  const n = clone(s);
  n[zone].size = Math.round(Math.max(MIN_SIZE, Math.min(size, Math.max(MIN_SIZE, max))));
  return n;
}

/**
 * Reconcile persisted state with the panels that exist now: drop unknown
 * panels, add new non-closable panels to their default zone, fix invalid
 * fields. Never throws on garbage input.
 */
export function reconcile(saved: unknown, panels: readonly PanelInfo[]): LayoutState {
  if (!saved || typeof saved !== 'object' || !ZONES.some((z) => z in saved)) return defaultLayout(panels);
  const known = new Map(panels.map((p) => [p.id, p]));
  const s = emptyLayout();
  const seen = new Set<string>();
  for (const zone of ZONES) {
    const z = (saved as Record<string, unknown>)[zone] as Partial<ZoneState> | undefined;
    if (!z || typeof z !== 'object') continue;
    const list = Array.isArray(z.panels) ? z.panels.filter((p): p is string => typeof p === 'string') : [];
    for (const p of list) {
      if (known.has(p) && !seen.has(p)) {
        s[zone].panels.push(p);
        seen.add(p);
      }
    }
    s[zone].active =
      typeof z.active === 'string' && s[zone].panels.includes(z.active) ? z.active : (s[zone].panels[0] ?? null);
    if (typeof z.size === 'number' && Number.isFinite(z.size)) s[zone].size = Math.max(MIN_SIZE, z.size);
    if (typeof z.visible === 'boolean') s[zone].visible = z.visible;
  }
  let out = s;
  for (const p of panels) {
    if (!seen.has(p.id) && !p.closable && p.openByDefault !== false) {
      out = addPanel(out, p.id, p.defaultZone, false);
    }
  }
  for (const zone of ZONES) if (out[zone].panels.length === 0 && zone !== 'center') out[zone].visible = false;
  return out;
}
