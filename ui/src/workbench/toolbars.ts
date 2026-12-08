/** Which toolbars show under the menu bar (View > Toolbars), persisted in `workbench.toolbars`. */
import { settings } from '../core/settings.ts';

export type ToolbarId = 'standard' | 'build' | 'debug';
export const TOOLBARS: readonly ToolbarId[] = ['standard', 'build', 'debug'];

function current(): Record<string, boolean> {
  const v = settings.state.values['workbench.toolbars'];
  return v && typeof v === 'object' ? (v as Record<string, boolean>) : {};
}

export function toolbarVisible(id: ToolbarId): boolean {
  return current()[id] !== false;
}

export function toggleToolbar(id: ToolbarId): Promise<void> {
  return settings.set('workbench.toolbars', { ...current(), [id]: !toolbarVisible(id) });
}
