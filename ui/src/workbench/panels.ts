import type { JSX } from 'solid-js';
import type { PanelInfo } from '../core/layout.ts';
import type { IconName } from '../ui/Icon.tsx';

export interface PanelDef extends PanelInfo {
  title: string;
  icon: IconName;
  /** Show in the activity bar. */
  activity?: boolean;
  component: () => JSX.Element;
}

const registry = new Map<string, PanelDef>();

export function registerPanel(p: PanelDef): void {
  registry.set(p.id, p);
}

export function panel(id: string): PanelDef | undefined {
  return registry.get(id);
}

export function allPanels(): PanelDef[] {
  return [...registry.values()];
}
