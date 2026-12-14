import type { JSX } from 'solid-js';
import type { PanelInfo } from '../core/layout.ts';
import { tr } from '../i18n/i18n.ts';
import type { IconName } from '../ui/Icon.tsx';

export interface PanelDef extends PanelInfo {
  title: string;
  icon: IconName;
  /** Full title for tooltips (e.g. a file path). */
  tooltip?: string;
  /** Unsaved-changes marker on the tab. */
  dirty?: () => boolean;
  /** Return false to cancel closing (e.g. the user kept unsaved edits). Documents only. */
  onBeforeClose?: () => Promise<boolean>;
  onClosed?: () => void;
  component: () => JSX.Element;
}

const registry = new Map<string, PanelDef>();
const factories: { prefix: string; make: (id: string) => PanelDef | undefined }[] = [];
const made = new Map<string, PanelDef>();

export function registerPanel(p: PanelDef): void {
  registry.set(p.id, p);
}

export function unregisterPanel(id: string): void {
  registry.delete(id);
}

/** Dynamic panels, e.g. `editor:<path>`. */
export function registerPanelFactory(prefix: string, make: (id: string) => PanelDef | undefined): void {
  factories.push({ prefix, make });
}

export function panel(id: string): PanelDef | undefined {
  const fixed = registry.get(id);
  if (fixed) return fixed;
  const cached = made.get(id);
  if (cached) return cached;
  const f = factories.find((x) => id.startsWith(x.prefix));
  const def = f?.make(id);
  if (def) made.set(id, def);
  return def;
}

export function forgetPanel(id: string): void {
  made.delete(id);
}

/** The title to show: a tool window's in the language of the interface, a document's as it is. */
export function titleOf(id: string): string | undefined {
  const p = panel(id);
  return p && (registry.has(id) ? tr(p.title) : p.title);
}

/** Static panels only (dynamic ones are not restored across restarts). */
export function allPanels(): PanelDef[] {
  return [...registry.values()];
}
