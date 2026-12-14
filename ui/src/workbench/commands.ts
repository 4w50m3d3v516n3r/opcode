/** Built-in UI commands. Everything the shell can do goes through the Command Bus. */

import { getCurrentWindow } from '@tauri-apps/api/window';
import { execute, type UiCommand } from '../core/commands.ts';
import { ZONES, type ZoneId, zoneOf, zonePanels } from '../core/layout.ts';
import { activeChannel, clearChannel, setActiveChannel } from '../core/log.ts';
import { clearAll, notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { applyTheme, currentTheme, themes } from '../core/theme.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { pluginHost } from '../plugins/host.ts';
import { layout, layoutActions } from './layoutStore.ts';
import { showQuickPick } from './palette.ts';
import { allPanels, titleOf } from './panels.ts';
import { TOOLBARS, type ToolbarId, toggleToolbar } from './toolbars.ts';

const ZONE_LABELS: Record<ZoneId, string> = {
  left: mark('Left dock'),
  center: mark('Document area'),
  right: mark('Right dock'),
  bottom: mark('Bottom dock'),
};

/** Set an enum setting: to `args.value`, or to what the user picks. */
async function pickSetting(key: string, placeholder: string, args?: unknown): Promise<void> {
  const schema = settings.state.schema[key];
  const current = settings.get<string>(key);
  const values = (schema?.enum ?? []) as string[];
  const given = argString(args, 'value');
  if (given !== undefined) {
    if (!values.includes(given)) throw new Error(`'${given}' is not one of ${values.join(', ')}`);
    await settings.set(key, given);
    return;
  }
  const picked = await showQuickPick(
    values.map((v) => ({ id: v, label: v, description: v === current ? 'current' : undefined, value: v })),
    { placeholder, activeId: current },
  );
  if (picked) await settings.set(key, picked.value);
}

async function selectTheme(): Promise<void> {
  const original = currentTheme()?.id;
  const picked = await showQuickPick(
    themes().map((t) => ({
      id: t.id,
      label: t.label,
      prefix: t.kind === 'light' ? tr('Light') : tr('Dark'),
      value: t.id,
    })),
    {
      placeholder: tr('Select color theme (↑↓ to preview)'),
      activeId: original,
      onActive: (item) => item && void applyTheme(item.value),
    },
  );
  if (picked) await settings.set('workbench.colorTheme', picked.value);
  else if (original) await applyTheme(original);
}

async function pickPlugin(placeholder: string): Promise<string | undefined> {
  const picked = await showQuickPick(
    pluginHost
      .list()
      .filter((p) => p.manifest.main)
      .map((p) => ({ id: p.manifest.id, label: p.manifest.name, description: p.manifest.id, value: p.manifest.id })),
    { placeholder },
  );
  return picked?.value;
}

function argString(args: unknown, key: string): string | undefined {
  if (args && typeof args === 'object' && key in args) {
    const v = (args as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

function zoomBy(delta: number | null): Promise<void> {
  const cur = settings.get<number>('window.zoom') ?? 100;
  const next = delta === null ? 100 : Math.max(50, Math.min(300, cur + delta));
  return settings.set('window.zoom', next);
}

export const workbenchCommands: UiCommand[] = [
  { id: 'workbench.selectTheme', title: 'Color Theme', category: 'Preferences', handler: selectTheme },
  {
    id: 'workbench.openSettings',
    title: 'Open Settings',
    category: 'Preferences',
    handler: () => layoutActions.reveal('settings'),
  },
  {
    id: 'workbench.selectConfiguration',
    title: 'Select Build Configuration',
    category: 'Build',
    description: 'Args (optional): { "value": "Debug" }',
    handler: (args) => pickSetting('build.configuration', tr('Select build configuration'), args),
  },
  {
    id: 'workbench.selectArchitecture',
    title: 'Select Target Architecture',
    category: 'Build',
    description: 'Args (optional): { "value": "x64" }',
    handler: (args) => pickSetting('build.architecture', tr('Select target architecture'), args),
  },
  {
    id: 'workbench.selectMaterial',
    title: 'Window Material',
    category: 'Preferences',
    handler: () => pickSetting('window.material', tr('Select window backdrop material')),
  },
  {
    id: 'workbench.toggleSidebar',
    title: 'Show/Hide Left Dock',
    category: 'View',
    handler: () => layoutActions.toggle('left'),
  },
  {
    id: 'workbench.toggleAuxiliaryBar',
    title: 'Show/Hide Right Dock',
    category: 'View',
    handler: () => layoutActions.toggle('right'),
  },
  {
    id: 'workbench.togglePanel',
    title: 'Show/Hide Bottom Dock',
    category: 'View',
    handler: () => layoutActions.toggle('bottom'),
  },
  {
    id: 'workbench.resetLayout',
    title: 'Reset Window Layout',
    category: 'Window',
    description: 'Back to the default layout (the debug layout while debugging).',
    handler: () => layoutActions.reset(),
  },
  {
    id: 'workbench.toggleToolbar',
    title: 'Show/Hide Toolbar',
    category: 'View',
    description: 'Args: { "toolbar": "standard|build|debug" }',
    handler: async (args) => {
      const id = argString(args, 'toolbar') as ToolbarId | undefined;
      if (!id || !TOOLBARS.includes(id)) throw new Error(`"toolbar" must be one of ${TOOLBARS.join(', ')}`);
      await toggleToolbar(id);
    },
  },
  { id: 'workbench.showOutput', title: 'Show Output', category: 'View', handler: () => layoutActions.reveal('output') },
  { id: 'output.clear', title: 'Clear Output', category: 'View', handler: () => clearChannel(activeChannel()) },
  {
    id: 'edit.copyText',
    title: 'Copy Text',
    category: 'Edit',
    description: 'Args: { "text": "<text>" }',
    handler: async (args) => {
      const text = argString(args, 'text');
      if (text) await navigator.clipboard.writeText(text);
    },
  },
  {
    id: 'workbench.showPlugins',
    title: 'Show Plugins',
    category: 'View',
    handler: () => layoutActions.reveal('plugins'),
  },
  { id: 'workbench.showWelcome', title: 'Welcome', category: 'Help', handler: () => layoutActions.reveal('welcome') },
  {
    id: 'workbench.closeActiveEditor',
    title: 'Close Document',
    category: 'Window',
    handler: () => {
      const active = layout.center.groups[0]?.active;
      if (active) return layoutActions.requestClose(active);
    },
  },
  {
    id: 'workbench.closeAllEditors',
    title: 'Close All Documents',
    category: 'Window',
    handler: async () => {
      // One at a time: each may ask about unsaved changes, and Cancel stops.
      for (const id of zonePanels(layout, 'center')) if (!(await layoutActions.requestClose(id))) return;
    },
  },
  {
    id: 'workbench.revealPanel',
    title: 'Reveal Panel',
    category: 'View',
    description: 'Args: { "panel": "<id>" }',
    handler: (args) => {
      const id = argString(args, 'panel');
      if (!id) throw new Error('missing "panel" argument');
      layoutActions.reveal(id);
    },
  },
  {
    id: 'workbench.movePanel',
    title: 'Move Window…',
    category: 'Window',
    description: 'Keyboard alternative to dragging tabs. Args: { "panel": "<id>", "zone": "left|center|right|bottom" }',
    handler: async (args) => {
      const panelId =
        argString(args, 'panel') ??
        (
          await showQuickPick(
            allPanels().map((p) => ({
              id: p.id,
              label: titleOf(p.id) ?? p.title,
              description: zoneOf(layout, p.id) ?? 'closed',
              value: p.id,
            })),
            { placeholder: tr('Select a window to move') },
          )
        )?.value;
      if (!panelId) return;
      const zone =
        (argString(args, 'zone') as ZoneId | undefined) ??
        (
          await showQuickPick(
            ZONES.map((z) => ({ id: z, label: tr(ZONE_LABELS[z]), value: z })),
            { placeholder: tr("Move '{0}' to…", titleOf(panelId) ?? panelId) },
          )
        )?.value;
      if (!zone) return;
      if (!ZONES.includes(zone)) throw new Error(`unknown zone '${zone}'`);
      layoutActions.move(panelId, zone);
    },
  },
  { id: 'workbench.zoomIn', title: 'Zoom In', category: 'View', handler: () => zoomBy(10) },
  { id: 'workbench.zoomOut', title: 'Zoom Out', category: 'View', handler: () => zoomBy(-10) },
  { id: 'workbench.zoomReset', title: 'Reset Zoom', category: 'View', handler: () => zoomBy(null) },
  { id: 'workbench.reloadWindow', title: 'Reload Window', category: 'Developer', handler: () => location.reload() },
  { id: 'notifications.clearAll', title: 'Clear All Notifications', category: 'Notifications', handler: clearAll },
  {
    id: 'plugins.reload',
    title: 'Reload Plugin',
    category: 'Plugins',
    description: 'Hot-reload one plugin. Args: { "plugin": "<id>" }',
    handler: async (args) => {
      const id = argString(args, 'plugin') ?? (await pickPlugin(tr('Select a plugin to reload')));
      if (!id) return;
      const ms = await pluginHost.reload(id);
      notify({ message: tr("Reloaded '{0}' in {1} ms", id, ms.toFixed(0)), severity: 'success' });
      return ms;
    },
  },
  {
    id: 'plugins.showLog',
    title: 'Show Plugin Log',
    category: 'Plugins',
    handler: async (args) => {
      const id = argString(args, 'plugin') ?? (await pickPlugin(tr('Select a plugin')));
      if (!id) return;
      setActiveChannel(`Plugin: ${id}`);
      layoutActions.reveal('output');
    },
  },
  {
    id: 'help.about',
    title: 'About Opcode',
    category: 'Help',
    handler: async () => {
      const v = await execute<{ opcode: string; pluginApi: string; tauri: string }>('app.version');
      notify({
        message: tr('Opcode {0}', v.opcode),
        detail: tr('Plugin API {0} · Tauri {1}', v.pluginApi, v.tauri),
        severity: 'info',
      });
    },
  },
  { id: 'window.minimize', title: 'Minimize Window', category: 'Window', handler: () => getCurrentWindow().minimize() },
  {
    id: 'window.toggleMaximize',
    title: 'Toggle Maximize',
    category: 'Window',
    handler: () => getCurrentWindow().toggleMaximize(),
  },
  { id: 'window.close', title: 'Close Window', category: 'Window', handler: () => getCurrentWindow().close() },
];
