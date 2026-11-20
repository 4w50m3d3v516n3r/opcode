import { describe, expect, it } from 'vitest';
import {
  closePanel,
  defaultLayout,
  MIN_SIZE,
  movePanel,
  type PanelInfo,
  reconcile,
  resizeZone,
  revealPanel,
  toggleZone,
  zoneOf,
} from './layout.ts';

const panels: PanelInfo[] = [
  { id: 'explorer', defaultZone: 'left' },
  { id: 'plugins', defaultZone: 'left' },
  { id: 'output', defaultZone: 'bottom' },
  { id: 'welcome', defaultZone: 'center', closable: true },
  { id: 'settings', defaultZone: 'center', closable: true, openByDefault: false },
];

describe('layout', () => {
  it('builds a default layout', () => {
    const s = defaultLayout(panels);
    expect(s.left.panels).toEqual(['explorer', 'plugins']);
    expect(s.left.active).toBe('explorer');
    expect(s.center.panels).toEqual(['welcome']);
    expect(s.right.visible).toBe(false);
    expect(zoneOf(s, 'settings')).toBeNull();
  });

  it('moves panels between zones and shows the target zone', () => {
    let s = defaultLayout(panels);
    s = movePanel(s, 'plugins', 'right');
    expect(s.left.panels).toEqual(['explorer']);
    expect(s.right).toMatchObject({ panels: ['plugins'], active: 'plugins', visible: true });
  });

  it('reorders within a zone', () => {
    let s = defaultLayout(panels);
    s = movePanel(s, 'explorer', 'left', 2);
    expect(s.left.panels).toEqual(['plugins', 'explorer']);
    s = movePanel(s, 'explorer', 'left', 0);
    expect(s.left.panels).toEqual(['explorer', 'plugins']);
  });

  it('reveals panels not in the layout and closes closable ones', () => {
    let s = defaultLayout(panels);
    s = revealPanel(s, panels[4] as PanelInfo);
    expect(s.center).toMatchObject({ panels: ['welcome', 'settings'], active: 'settings' });
    s = closePanel(s, 'settings');
    expect(s.center).toMatchObject({ panels: ['welcome'], active: 'welcome' });
  });

  it('toggles zones but never shows an empty zone', () => {
    let s = defaultLayout(panels);
    s = toggleZone(s, 'left');
    expect(s.left.visible).toBe(false);
    s = toggleZone(s, 'left');
    expect(s.left.visible).toBe(true);
    expect(toggleZone(s, 'right').right.visible).toBe(false);
  });

  it('clamps sizes', () => {
    const s = defaultLayout(panels);
    expect(resizeZone(s, 'left', 10, 1000).left.size).toBe(MIN_SIZE);
    expect(resizeZone(s, 'left', 5000, 900).left.size).toBe(900);
  });

  it('reconciles garbage and stale state', () => {
    expect(reconcile(null, panels)).toEqual(defaultLayout(panels));
    expect(reconcile('nope', panels)).toEqual(defaultLayout(panels));
    // The setting's schema default is {}: first run must get the default layout.
    expect(reconcile({}, panels).center.panels).toEqual(['welcome']);
    const saved = {
      left: { panels: ['explorer', 'gone', 'explorer', 42], active: 'gone', size: 50, visible: true },
      bottom: { panels: [], visible: true },
    };
    const s = reconcile(saved, panels);
    expect(s.left.panels).toEqual(['explorer', 'plugins']);
    expect(s.left.active).toBe('explorer');
    expect(s.left.size).toBe(MIN_SIZE);
    expect(s.bottom.panels).toEqual(['output']);
    expect(s.center.panels).toEqual([]);
  });
});
