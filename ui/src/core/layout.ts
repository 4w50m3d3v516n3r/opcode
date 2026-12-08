/**
 * Dock layout model, Visual Studio style: three tool-window docks (left,
 * right, bottom) around the document area. Each dock holds one or more tab
 * groups side by side (bottom) or stacked (left/right), so several tool
 * windows stay visible at once: Locals next to the Call Stack next to the
 * Output. The document area (center) is a single tab group.
 *
 * Pure functions over a serializable state; the Solid store, persistence and
 * the design/debug layout switch live in workbench code.
 */

export type ZoneId = 'left' | 'center' | 'right' | 'bottom';
export const ZONES: readonly ZoneId[] = ['left', 'center', 'right', 'bottom'];
export const TOOL_ZONES: readonly Exclude<ZoneId, 'center'>[] = ['left', 'right', 'bottom'];

export interface GroupState {
  /** Stable id: a well-known group ('bottom.output') or one the user made by docking. */
  id: string;
  panels: string[];
  active: string | null;
  /** Share of the dock's length (flex-grow); relative to the other groups. */
  weight: number;
}

export interface ZoneState {
  groups: GroupState[];
  /** Width (left/right) or height (bottom) in px. Ignored for center. */
  size: number;
  visible: boolean;
}

export interface LayoutState {
  left: ZoneState;
  center: ZoneState;
  right: ZoneState;
  bottom: ZoneState;
  /** Every panel this layout has seen: a tool window the user closed stays closed. */
  known: string[];
}

export interface PanelInfo {
  id: string;
  defaultZone: ZoneId;
  /** Tab group in the default zone (default `<zone>.main`). */
  defaultGroup?: string;
  /** Documents (center) open on demand; closing removes them for good. */
  closable?: boolean;
  /** Start in the layout (otherwise it appears only when opened). */
  openByDefault?: boolean;
  /** Where the window goes in the debug layout, and whether it opens there by default. */
  debug?: { zone?: ZoneId; group?: string; open?: boolean };
}

export const MIN_SIZE = 160;
const DEFAULT_SIZES: Record<ZoneId, number> = { left: 280, center: 0, right: 340, bottom: 260 };
export const CENTER_GROUP = 'center.main';

/** Where well-known groups go within their dock, first to last. */
const GROUP_ORDER = [
  'left.main',
  'right.debug',
  'right.cpu',
  'right.main',
  'bottom.locals',
  'bottom.stack',
  'bottom.console',
  'bottom.main',
  'bottom.output',
];

export function groupOf(p: PanelInfo, mode: 'design' | 'debug' = 'design'): { zone: ZoneId; group: string } {
  if (mode === 'debug' && p.debug) {
    const zone = p.debug.zone ?? p.defaultZone;
    return { zone, group: zone === 'center' ? CENTER_GROUP : (p.debug.group ?? p.defaultGroup ?? `${zone}.main`) };
  }
  const zone = p.defaultZone;
  return { zone, group: zone === 'center' ? CENTER_GROUP : (p.defaultGroup ?? `${zone}.main`) };
}

function group(id: string): GroupState {
  return { id, panels: [], active: null, weight: 1 };
}

export function emptyLayout(): LayoutState {
  const z = (zone: ZoneId, visible: boolean): ZoneState => ({
    groups: zone === 'center' ? [group(CENTER_GROUP)] : [],
    size: DEFAULT_SIZES[zone],
    visible,
  });
  return {
    left: z('left', true),
    center: z('center', true),
    right: z('right', true),
    bottom: z('bottom', true),
    known: [],
  };
}

export function clone(s: LayoutState): LayoutState {
  const z = (x: ZoneState): ZoneState => ({ ...x, groups: x.groups.map((g) => ({ ...g, panels: [...g.panels] })) });
  return { left: z(s.left), center: z(s.center), right: z(s.right), bottom: z(s.bottom), known: [...s.known] };
}

export interface Location {
  zone: ZoneId;
  group: GroupState;
}

export function locate(s: LayoutState, panel: string): Location | null {
  for (const zone of ZONES) {
    const g = s[zone].groups.find((x) => x.panels.includes(panel));
    if (g) return { zone, group: g };
  }
  return null;
}

export function zoneOf(s: LayoutState, panel: string): ZoneId | null {
  return locate(s, panel)?.zone ?? null;
}

/** Panels of a zone, in group order. */
export function zonePanels(s: LayoutState, zone: ZoneId): string[] {
  return s[zone].groups.flatMap((g) => g.panels);
}

/** Is the panel on screen: in a shown dock and the active tab of its group? */
export function isShowing(s: LayoutState, panel: string): boolean {
  const l = locate(s, panel);
  return !!l && s[l.zone].visible && l.group.active === panel;
}

function remember(n: LayoutState, panel: string): void {
  if (!n.known.includes(panel)) n.known.push(panel);
}

/** The group with this id in the zone, created at its place if missing. */
function ensureGroup(n: LayoutState, zone: ZoneId, id: string): GroupState {
  const groups = n[zone].groups;
  if (zone === 'center') return groups[0] as GroupState;
  const found = groups.find((g) => g.id === id);
  if (found) return found;
  const g = group(id);
  const rank = (x: string) => {
    const i = GROUP_ORDER.indexOf(x);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  const at = groups.findIndex((x) => rank(x.id) > rank(id));
  groups.splice(at < 0 ? groups.length : at, 0, g);
  return g;
}

function removeFrom(n: LayoutState, panel: string): void {
  const l = locate(n, panel);
  if (!l) return;
  const list = l.group.panels;
  const i = list.indexOf(panel);
  list.splice(i, 1);
  if (l.group.active === panel) l.group.active = list[Math.min(i, list.length - 1)] ?? null;
  if (l.zone !== 'center' && list.length === 0) {
    n[l.zone].groups = n[l.zone].groups.filter((g) => g !== l.group);
  }
}

function insert(g: GroupState, panel: string, activate: boolean, index?: number): void {
  const at = index === undefined ? g.panels.length : Math.max(0, Math.min(index, g.panels.length));
  g.panels.splice(at, 0, panel);
  if (activate || !g.active) g.active = panel;
}

let userGroups = 0;
function newGroupId(zone: ZoneId): string {
  userGroups += 1;
  return `${zone}.g${Date.now().toString(36)}${userGroups}`;
}

export interface DockTarget {
  zone: ZoneId;
  /** Into this group (tab strip drop). */
  group?: string;
  /** Tab index within the group. */
  index?: number;
  /** Dock as a new group at the end of the zone (dock guide drop). */
  newGroup?: boolean;
}

/** Move a panel (activate and show it). Without a group: its default group if it lives in that zone, else the zone's first group. */
export function movePanel(s: LayoutState, panel: string, target: DockTarget | ZoneId, info?: PanelInfo): LayoutState {
  const t: DockTarget = typeof target === 'string' ? { zone: target } : target;
  const n = clone(s);
  const from = locate(n, panel);
  let index = t.index;
  if (from && t.group && from.group.id === t.group && index !== undefined && from.group.panels.indexOf(panel) < index) {
    index -= 1;
  }
  // Moving the last tab of a group onto its own group: nothing changes.
  if (t.newGroup && from?.zone === t.zone && from.group.panels.length === 1 && t.zone !== 'center') return s;
  removeFrom(n, panel);
  let gid: string;
  if (t.zone === 'center') gid = CENTER_GROUP;
  else if (t.newGroup) gid = newGroupId(t.zone);
  else if (t.group) gid = t.group;
  else {
    const def = info ? groupOf(info) : null;
    gid = def && def.zone === t.zone ? def.group : (n[t.zone].groups[0]?.id ?? `${t.zone}.main`);
  }
  const g = ensureGroup(n, t.zone, gid);
  if (t.newGroup && t.zone !== 'center') {
    // A new group goes last, after the well-known ones.
    n[t.zone].groups = [...n[t.zone].groups.filter((x) => x !== g), g];
  }
  insert(g, panel, true, index);
  n[t.zone].visible = true;
  remember(n, panel);
  return n;
}

/** Show and activate a panel; a panel not in the layout opens in its group for the mode. */
export function revealPanel(s: LayoutState, panel: PanelInfo, mode: 'design' | 'debug' = 'design'): LayoutState {
  const n = clone(s);
  const l = locate(n, panel.id);
  if (l) {
    l.group.active = panel.id;
    n[l.zone].visible = true;
    return n;
  }
  const at = groupOf(panel, mode);
  insert(ensureGroup(n, at.zone, at.group), panel.id, true);
  n[at.zone].visible = true;
  remember(n, panel.id);
  return n;
}

/** Remove a panel from the layout (a document closes, a tool window hides). */
export function closePanel(s: LayoutState, panel: string): LayoutState {
  const n = clone(s);
  removeFrom(n, panel);
  return n;
}

export function activate(s: LayoutState, panel: string): LayoutState {
  const n = clone(s);
  const l = locate(n, panel);
  if (l) l.group.active = panel;
  return n;
}

export function toggleZone(s: LayoutState, zone: ZoneId): LayoutState {
  if (zone === 'center') return s;
  const n = clone(s);
  n[zone].visible = !n[zone].visible && n[zone].groups.length > 0;
  return n;
}

export function resizeZone(s: LayoutState, zone: ZoneId, size: number, max: number): LayoutState {
  const n = clone(s);
  n[zone].size = Math.round(Math.max(MIN_SIZE, Math.min(size, Math.max(MIN_SIZE, max))));
  return n;
}

/** New relative sizes of a zone's groups (one weight per group). */
export function resizeGroups(s: LayoutState, zone: ZoneId, weights: number[]): LayoutState {
  const n = clone(s);
  n[zone].groups.forEach((g, i) => {
    const w = weights[i];
    if (typeof w === 'number' && Number.isFinite(w) && w > 0) g.weight = w;
  });
  return n;
}

/** The default design layout. */
export function defaultLayout(panels: readonly PanelInfo[]): LayoutState {
  const n = emptyLayout();
  for (const p of panels) {
    if (p.openByDefault === false) continue;
    const at = groupOf(p);
    insert(ensureGroup(n, at.zone, at.group), p.id, false);
  }
  for (const p of panels) remember(n, p.id);
  n.right.visible = n.right.groups.length > 0;
  return n;
}

/**
 * The default debug layout: the design layout's windows, plus the debug
 * windows in their own groups, each group showing its first debug window.
 * The Output and the other windows keep their tabs and stay visible.
 */
export function defaultDebugLayout(design: LayoutState, panels: readonly PanelInfo[]): LayoutState {
  const n = clone(design);
  const activated = new Set<string>();
  for (const p of panels) {
    if (!p.debug?.open) continue;
    removeFrom(n, p.id);
    const at = groupOf(p, 'debug');
    const g = ensureGroup(n, at.zone, at.group);
    insert(g, p.id, !activated.has(g.id));
    activated.add(g.id);
    n[at.zone].visible = true;
    remember(n, p.id);
  }
  // Locals, Console and Output side by side need some height.
  if (n.bottom.size < 280) n.bottom.size = 280;
  return n;
}

/** A layout's tool docks with another layout's documents. */
export function withCenter(tools: LayoutState, center: ZoneState, known: readonly string[] = []): LayoutState {
  const n = clone(tools);
  n.center = { ...center, groups: center.groups.map((g) => ({ ...g, panels: [...g.panels] })) };
  for (const k of known) remember(n, k);
  // A document cannot be in both: the document area wins.
  const docs = new Set(zonePanels(n, 'center'));
  for (const zone of TOOL_ZONES) {
    for (const g of n[zone].groups) {
      g.panels = g.panels.filter((p) => !docs.has(p));
      if (g.active && !g.panels.includes(g.active)) g.active = g.panels[0] ?? null;
    }
    n[zone].groups = n[zone].groups.filter((g) => g.panels.length > 0);
  }
  return n;
}

function readGroup(
  raw: unknown,
  fallbackId: string,
): { id: string; panels: string[]; active: unknown; weight: unknown } {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    id: typeof g.id === 'string' && g.id ? g.id : fallbackId,
    panels: Array.isArray(g.panels) ? g.panels.filter((p): p is string => typeof p === 'string') : [],
    active: g.active,
    weight: g.weight,
  };
}

/**
 * Reconcile persisted state with the panels that exist now: drop unknown
 * panels, add new default panels the layout has never seen, fix invalid
 * fields, and read the old single-tab-group format. Never throws on garbage.
 * `mode` 'debug' reads a saved debug layout (debug windows count as known).
 */
export function reconcile(
  saved: unknown,
  panels: readonly PanelInfo[],
  mode: 'design' | 'debug' = 'design',
): LayoutState {
  if (!saved || typeof saved !== 'object' || !ZONES.some((z) => z in saved)) return defaultLayout(panels);
  const src = saved as Record<string, unknown>;
  const known = new Map(panels.map((p) => [p.id, p]));
  const s = emptyLayout();
  const seen = new Set<string>();
  const prevKnown = Array.isArray(src.known) ? src.known.filter((k): k is string => typeof k === 'string') : null;
  const legacy = !ZONES.some((z) => {
    const v = src[z] as Record<string, unknown> | undefined;
    return !!v && Array.isArray(v.groups);
  });

  for (const zone of ZONES) {
    const z = src[zone] as Record<string, unknown> | undefined;
    if (!z || typeof z !== 'object') continue;
    if (typeof z.size === 'number' && Number.isFinite(z.size)) s[zone].size = Math.max(MIN_SIZE, z.size);
    if (typeof z.visible === 'boolean') s[zone].visible = z.visible;
    if (legacy) {
      // One tab group per dock (before 0.2): every window back to its own group,
      // and debug windows the debugger opened leave the design layout.
      const list = Array.isArray(z.panels) ? z.panels.filter((p): p is string => typeof p === 'string') : [];
      for (const id of list) {
        const p = known.get(id);
        if (!p || seen.has(id)) continue;
        if (mode === 'design' && p.debug && p.openByDefault === false && zone !== 'center') continue;
        seen.add(id);
        const def = groupOf(p);
        const g = ensureGroup(s, zone, def.zone === zone ? def.group : `${zone}.main`);
        insert(g, id, z.active === id);
      }
      continue;
    }
    const groups = Array.isArray(z.groups) ? z.groups : [];
    groups.forEach((raw, i) => {
      const r = readGroup(raw, `${zone}.g${i}`);
      const g = zone === 'center' ? (s.center.groups[0] as GroupState) : ensureGroup(s, zone, r.id);
      if (zone !== 'center') {
        // Keep the saved order of groups.
        s[zone].groups = [...s[zone].groups.filter((x) => x !== g), g];
        if (typeof r.weight === 'number' && Number.isFinite(r.weight) && r.weight > 0) g.weight = r.weight;
      }
      for (const id of r.panels) {
        if (!known.has(id) || seen.has(id)) continue;
        seen.add(id);
        insert(g, id, r.active === id);
      }
    });
  }
  for (const zone of ZONES) {
    if (zone !== 'center') s[zone].groups = s[zone].groups.filter((g) => g.panels.length > 0);
    for (const g of s[zone].groups) if (!g.active || !g.panels.includes(g.active)) g.active = g.panels[0] ?? null;
  }
  s.known = prevKnown ? prevKnown.filter((k) => known.has(k)) : [...seen];
  for (const id of seen) remember(s, id);
  let out = s;
  for (const p of panels) {
    if (seen.has(p.id) || out.known.includes(p.id)) continue;
    const open = mode === 'debug' ? (p.debug?.open ?? p.openByDefault !== false) : p.openByDefault !== false;
    if (!p.closable && open) out = revealInBackground(out, p, mode);
    else remember(out, p.id);
  }
  for (const zone of TOOL_ZONES) if (out[zone].groups.length === 0) out[zone].visible = false;
  return out;
}

/** Add a panel to its group without taking the group's active tab. */
function revealInBackground(s: LayoutState, p: PanelInfo, mode: 'design' | 'debug'): LayoutState {
  const n = clone(s);
  const at = groupOf(p, mode);
  insert(ensureGroup(n, at.zone, at.group), p.id, false);
  remember(n, p.id);
  return n;
}
