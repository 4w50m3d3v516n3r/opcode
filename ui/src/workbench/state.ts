/** Reactive plugin set, plus the one function that applies a new set everywhere. */

import { createSignal, lazy } from 'solid-js';
import type { DiscoveredPlugin, PluginProblem, PluginsPayload } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { setAvailableThemes } from '../core/theme.ts';
import { setLanguageContributions } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { setLanguageServers } from '../lsp/manager.ts';
import { panelId } from '../plugins/bridge.ts';
import { pluginHost } from '../plugins/host.ts';
import { WebviewPanel } from '../plugins/WebviewPanel.tsx';
import type { IconName } from '../ui/Icon.tsx';
import { setPluginKeybindings } from './keys.ts';
import { registerPanel, unregisterPanel } from './panels.ts';

const [plugins, setPlugins] = createSignal<DiscoveredPlugin[]>([]);
const [pluginProblems, setPluginProblems] = createSignal<PluginProblem[]>([]);

export { pluginProblems, plugins };

const ICONS: IconName[] = [
  'files',
  'search',
  'plugins',
  'debug',
  'packages',
  'output',
  'problems',
  'settings',
  'chip',
  'info',
  'theme',
  'layout',
];
let pluginPanelIds: string[] = [];
// The Markdown renderer (marked + DOMPurify) loads with the first plugin panel shown.
const MarkdownPanel = lazy(() => import('../panels/MarkdownPanel.tsx').then((m) => ({ default: m.MarkdownPanel })));

function registerPluginPanels(list: DiscoveredPlugin[]): void {
  for (const id of pluginPanelIds) unregisterPanel(id);
  pluginPanelIds = [];
  for (const p of list) {
    for (const panel of p.manifest.contributes.panels ?? []) {
      const id = panelId(p.manifest.id, panel.id);
      pluginPanelIds.push(id);
      registerPanel({
        id,
        title: panel.title,
        icon: ICONS.includes(panel.icon as IconName) ? (panel.icon as IconName) : 'plugins',
        defaultZone: panel.zone ?? 'right',
        openByDefault: false,
        component: panel.webview
          ? () =>
              WebviewPanel({
                plugin: p.manifest.id,
                panel: panel.id,
                page: panel.webview as string,
                title: panel.title,
              })
          : () => MarkdownPanel({ id, empty: tr('{0} has nothing to show yet.', p.manifest.name) }),
      });
    }
  }
}

export async function applyPlugins(p: PluginsPayload): Promise<void> {
  await pluginHost.setPlugins(p.plugins);
  setAvailableThemes(p.plugins);
  setPluginKeybindings(p.plugins);
  setLanguageContributions(p.plugins);
  setLanguageServers(p.plugins);
  registerPluginPanels(p.plugins);
  setPlugins(p.plugins);
  setPluginProblems(p.problems);
  for (const pr of p.problems) log.warn(`plugin ${pr.plugin ?? pr.dir}: ${pr.message}`);
  log.info(`${p.plugins.length} plugins discovered (${p.problems.length} problems)`);
}
