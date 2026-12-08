import { describe, expect, it } from 'vitest';
import {
  closePanel,
  defaultDebugLayout,
  defaultLayout,
  isShowing,
  type LayoutState,
  locate,
  MIN_SIZE,
  movePanel,
  type PanelInfo,
  reconcile,
  resizeGroups,
  resizeZone,
  revealPanel,
  toggleZone,
  withCenter,
  type ZoneId,
  zoneOf,
} from './layout.ts';

const panels: PanelInfo[] = [
  { id: 'explorer', defaultZone: 'left' },
  { id: 'plugins', defaultZone: 'left' },
  { id: 'output', defaultZone: 'bottom', defaultGroup: 'bottom.output' },
  { id: 'build-log', defaultZone: 'bottom', defaultGroup: 'bottom.output' },
  {
    id: 'debug-console',
    defaultZone: 'bottom',
    defaultGroup: 'bottom.output',
    debug: { group: 'bottom.console', open: true },
  },
  {
    id: 'variables',
    defaultZone: 'bottom',
    defaultGroup: 'bottom.locals',
    openByDefault: false,
    debug: { open: true },
  },
  { id: 'watch', defaultZone: 'bottom', defaultGroup: 'bottom.locals', openByDefault: false, debug: { open: true } },
  { id: 'callstack', defaultZone: 'right', defaultGroup: 'right.debug', openByDefault: false, debug: { open: true } },
  { id: 'memory', defaultZone: 'bottom', defaultGroup: 'bottom.locals', openByDefault: false, debug: {} },
  { id: 'welcome', defaultZone: 'center', closable: true },
  { id: 'settings', defaultZone: 'center', closable: true, openByDefault: false },
];
const P = (id: string) => panels.find((p) => p.id === id) as PanelInfo;

/** Each group of a zone as its panel list. */
const groups = (s: LayoutState, z: ZoneId) => s[z].groups.map((g) => g.panels);
const actives = (s: LayoutState, z: ZoneId) => s[z].groups.map((g) => g.active);

describe('layout', () => {
  it('builds a default layout with groups', () => {
    const s = defaultLayout(panels);
    expect(groups(s, 'left')).toEqual([['explorer', 'plugins']]);
    expect(groups(s, 'bottom')).toEqual([['output', 'build-log', 'debug-console']]);
    expect(actives(s, 'bottom')).toEqual(['output']);
    expect(groups(s, 'center')).toEqual([['welcome']]);
    expect(s.right.visible).toBe(false);
    expect(zoneOf(s, 'settings')).toBeNull();
  });

  it('moves panels between zones and shows the target zone', () => {
    let s = defaultLayout(panels);
    s = movePanel(s, 'plugins', 'right');
    expect(groups(s, 'left')).toEqual([['explorer']]);
    expect(groups(s, 'right')).toEqual([['plugins']]);
    expect(s.right.visible).toBe(true);
  });

  it('reorders within a group', () => {
    let s = defaultLayout(panels);
    s = movePanel(s, 'explorer', { zone: 'left', group: 'left.main', index: 2 });
    expect(groups(s, 'left')).toEqual([['plugins', 'explorer']]);
    s = movePanel(s, 'explorer', { zone: 'left', group: 'left.main', index: 0 });
    expect(groups(s, 'left')).toEqual([['explorer', 'plugins']]);
  });

  it('docks a window as a new group next to the others, and drops empty groups', () => {
    let s = defaultLayout(panels);
    s = movePanel(s, 'build-log', { zone: 'bottom', newGroup: true });
    expect(groups(s, 'bottom')).toEqual([['output', 'debug-console'], ['build-log']]);
    // Both show at once.
    expect(isShowing(s, 'output')).toBe(true);
    expect(isShowing(s, 'build-log')).toBe(true);
    s = movePanel(s, 'build-log', { zone: 'bottom', group: 'bottom.output', index: 1 });
    expect(groups(s, 'bottom')).toEqual([['output', 'build-log', 'debug-console']]);
  });

  it('reveals a window in its own group without hiding the others', () => {
    let s = defaultLayout(panels);
    s = revealPanel(s, P('variables'));
    expect(groups(s, 'bottom')).toEqual([['variables'], ['output', 'build-log', 'debug-console']]);
    expect(isShowing(s, 'output')).toBe(true);
    expect(isShowing(s, 'variables')).toBe(true);
  });

  it('reveals documents and closes them', () => {
    let s = defaultLayout(panels);
    s = revealPanel(s, P('settings'));
    expect(s.center.groups[0]).toMatchObject({ panels: ['welcome', 'settings'], active: 'settings' });
    s = closePanel(s, 'settings');
    expect(s.center.groups[0]).toMatchObject({ panels: ['welcome'], active: 'welcome' });
  });

  it('builds the debug layout: debug windows beside the Output, which stays visible', () => {
    const design = defaultLayout(panels);
    const s = defaultDebugLayout(design, panels);
    expect(groups(s, 'bottom')).toEqual([['variables', 'watch'], ['debug-console'], ['output', 'build-log']]);
    expect(actives(s, 'bottom')).toEqual(['variables', 'debug-console', 'output']);
    expect(groups(s, 'right')).toEqual([['callstack']]);
    expect(s.right.visible).toBe(true);
    for (const id of ['output', 'variables', 'debug-console', 'callstack', 'explorer'])
      expect(isShowing(s, id), id).toBe(true);
    // The design layout is untouched.
    expect(groups(design, 'bottom')).toEqual([['output', 'build-log', 'debug-console']]);
  });

  it('keeps the documents when switching layouts', () => {
    const design = revealPanel(defaultLayout(panels), P('settings'));
    const debug = defaultDebugLayout(defaultLayout(panels), panels);
    const s = withCenter(debug, design.center);
    expect(s.center.groups[0]?.panels).toEqual(['welcome', 'settings']);
    // A window moved into the documents is not also in a dock.
    const moved = movePanel(design, 'output', 'center');
    expect(locate(withCenter(debug, moved.center), 'output')?.zone).toBe('center');
  });

  it('toggles zones but never shows an empty zone', () => {
    let s = defaultLayout(panels);
    s = toggleZone(s, 'left');
    expect(s.left.visible).toBe(false);
    s = toggleZone(s, 'left');
    expect(s.left.visible).toBe(true);
    expect(toggleZone(s, 'right').right.visible).toBe(false);
  });

  it('clamps sizes and keeps group weights positive', () => {
    const s = defaultLayout(panels);
    expect(resizeZone(s, 'left', 10, 1000).left.size).toBe(MIN_SIZE);
    expect(resizeZone(s, 'left', 5000, 900).left.size).toBe(900);
    const d = defaultDebugLayout(s, panels);
    const r = resizeGroups(d, 'bottom', [300, -1, Number.NaN]);
    expect(r.bottom.groups.map((g) => g.weight)).toEqual([300, 1, 1]);
  });

  it('keeps a closed tool window closed across restarts', () => {
    const s = closePanel(defaultLayout(panels), 'plugins');
    const again = reconcile(JSON.parse(JSON.stringify(s)), panels);
    expect(groups(again, 'left')).toEqual([['explorer']]);
    // A window that is new to this layout still appears.
    const newer = reconcile(JSON.parse(JSON.stringify(s)), [...panels, { id: 'terminal', defaultZone: 'bottom' }]);
    expect(zoneOf(newer, 'terminal')).toBe('bottom');
  });

  it('round-trips groups, order and weights', () => {
    let s = defaultDebugLayout(defaultLayout(panels), panels);
    s = resizeGroups(s, 'bottom', [2, 1, 3]);
    s = movePanel(s, 'memory', { zone: 'bottom', newGroup: true });
    const back = reconcile(JSON.parse(JSON.stringify(s)), panels, 'debug');
    expect(groups(back, 'bottom')).toEqual(groups(s, 'bottom'));
    expect(back.bottom.groups.map((g) => g.weight)).toEqual(s.bottom.groups.map((g) => g.weight));
    expect(actives(back, 'bottom')).toEqual(actives(s, 'bottom'));
  });

  it('reconciles garbage and stale state', () => {
    expect(reconcile(null, panels)).toEqual(defaultLayout(panels));
    expect(reconcile('nope', panels)).toEqual(defaultLayout(panels));
    // The setting's schema default is {}: first run must get the default layout.
    expect(reconcile({}, panels).center.groups[0]?.panels).toEqual(['welcome']);
    const s = reconcile(
      {
        left: { groups: [{ id: 'left.main', panels: ['explorer', 'gone', 'explorer', 42], active: 'gone' }], size: 50 },
        bottom: { groups: [null, { panels: 'x' }], visible: true },
        known: ['explorer', 'output', 7],
      },
      panels,
    );
    expect(groups(s, 'left')).toEqual([['explorer', 'plugins']]);
    expect(actives(s, 'left')).toEqual(['explorer']);
    expect(s.left.size).toBe(MIN_SIZE);
    // Output was known and is gone: closed. Build Log and the console are new: added.
    expect(groups(s, 'bottom')).toEqual([['build-log', 'debug-console']]);
    expect(groups(s, 'center')).toEqual([[]]);
  });

  it('reads the old one-group-per-dock format and sorts windows into their groups', () => {
    const saved = {
      left: { panels: ['explorer', 'gone', 'explorer', 42], active: 'gone', size: 50, visible: true },
      bottom: { panels: ['output', 'variables', 'debug-console', 'watch'], active: 'variables', visible: true },
      right: { panels: ['callstack'], active: 'callstack', visible: true },
    };
    const s = reconcile(saved, panels);
    expect(groups(s, 'left')).toEqual([['explorer', 'plugins']]);
    expect(s.left.size).toBe(MIN_SIZE);
    // Debug windows the debugger had opened leave the design layout.
    expect(groups(s, 'bottom')).toEqual([['output', 'debug-console', 'build-log']]);
    expect(s.right.groups).toEqual([]);
    expect(s.right.visible).toBe(false);
    expect(groups(s, 'center')).toEqual([[]]);
  });
});
