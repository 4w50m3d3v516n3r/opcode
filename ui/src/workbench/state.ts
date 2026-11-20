/** Reactive plugin set, plus the one function that applies a new set everywhere. */
import { createSignal } from 'solid-js';
import type { DiscoveredPlugin, PluginProblem, PluginsPayload } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { setAvailableThemes } from '../core/theme.ts';
import { pluginHost } from '../plugins/host.ts';
import { setPluginKeybindings } from './keys.ts';

const [plugins, setPlugins] = createSignal<DiscoveredPlugin[]>([]);
const [pluginProblems, setPluginProblems] = createSignal<PluginProblem[]>([]);

export { pluginProblems, plugins };

export async function applyPlugins(p: PluginsPayload): Promise<void> {
  await pluginHost.setPlugins(p.plugins);
  setAvailableThemes(p.plugins);
  setPluginKeybindings(p.plugins);
  setPlugins(p.plugins);
  setPluginProblems(p.problems);
  for (const pr of p.problems) log.warn(`plugin ${pr.plugin ?? pr.dir}: ${pr.message}`);
  log.info(`${p.plugins.length} plugins discovered (${p.problems.length} problems)`);
}
