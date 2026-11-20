import './styles/base.css';
import './styles/shell.css';
import './styles/panels.css';

import { render } from 'solid-js/web';
import { App } from './App.tsx';
import { registerUiCommands, setCommands, startCommandListener } from './core/commands.ts';
import { ipc } from './core/ipc.ts';
import { log } from './core/log.ts';
import { settings } from './core/settings.ts';
import { OutputPanel } from './panels/OutputPanel.tsx';
import { placeholder } from './panels/Placeholder.tsx';
import { PluginsPanel } from './panels/PluginsPanel.tsx';
import { SettingsPanel } from './panels/SettingsPanel.tsx';
import { Welcome } from './panels/Welcome.tsx';
import { pluginHost } from './plugins/host.ts';
import { initAppearance } from './workbench/appearance.ts';
import { workbenchCommands } from './workbench/commands.ts';
import { installKeyListener } from './workbench/keys.ts';
import { layoutActions } from './workbench/layoutStore.ts';
import { registerPanel } from './workbench/panels.ts';
import { applyPlugins } from './workbench/state.ts';

function registerPanels(): void {
  registerPanel({
    id: 'explorer',
    title: 'Explorer',
    icon: 'files',
    defaultZone: 'left',
    activity: true,
    component: placeholder('folder', 'No folder open', 'Open a folder or a single source file to start.', 'M1'),
  });
  registerPanel({
    id: 'search',
    title: 'Search',
    icon: 'search',
    defaultZone: 'left',
    activity: true,
    component: placeholder('search', 'Search', 'Project-wide search powered by ripgrep.', 'M1'),
  });
  registerPanel({
    id: 'debug',
    title: 'Run & Debug',
    icon: 'debug',
    defaultZone: 'left',
    activity: true,
    component: placeholder('debug', 'Run & Debug', 'GDB (DAP) with registers, memory and disassembly views.', 'M4'),
  });
  registerPanel({
    id: 'packages',
    title: 'Packages',
    icon: 'packages',
    defaultZone: 'left',
    activity: true,
    component: placeholder('packages', 'Packages', 'MSYS2, vcpkg and the asm package registry.', 'M5'),
  });
  registerPanel({
    id: 'plugins',
    title: 'Plugins',
    icon: 'plugins',
    defaultZone: 'left',
    activity: true,
    component: PluginsPanel,
  });
  registerPanel({ id: 'output', title: 'Output', icon: 'output', defaultZone: 'bottom', component: OutputPanel });
  registerPanel({
    id: 'problems',
    title: 'Problems',
    icon: 'problems',
    defaultZone: 'bottom',
    component: placeholder('problems', 'No problems', 'Compiler, assembler and linker diagnostics appear here.', 'M3'),
  });
  registerPanel({
    id: 'welcome',
    title: 'Welcome',
    icon: 'command',
    defaultZone: 'center',
    closable: true,
    component: Welcome,
  });
  registerPanel({
    id: 'settings',
    title: 'Settings',
    icon: 'settings',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: SettingsPanel,
  });
}

async function boot(): Promise<void> {
  const t0 = performance.now();
  const [, b] = await Promise.all([ipc.webviewReset(), ipc.bootstrap()]);

  settings.load(b.settings);
  setCommands(b.commands);
  registerPanels();
  layoutActions.init(settings.get('workbench.layout'));
  await applyPlugins(b.plugins);

  await Promise.all([
    startCommandListener(),
    registerUiCommands(workbenchCommands),
    ipc.onSettingsChanged((changes) => {
      settings.applyChanges(changes);
      pluginHost.broadcastSettingsChanged(Object.keys(changes));
    }),
    ipc.onPluginsChanged(async (p) => {
      settings.load(p.settings);
      setCommands(p.commands);
      await applyPlugins(p.plugins);
      pluginHost.activateStartupPlugins();
    }),
  ]);
  setCommands(await ipc.commandsList());
  installKeyListener();

  const root = document.getElementById('root') as HTMLElement;
  render(() => <App version={b.version} />, root);
  await initAppearance();

  // Ready = first frame with the themed, interactive shell painted.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      void ipc.appReady();
      log.info(`UI ready in ${(performance.now() - t0).toFixed(0)} ms (since script start)`);
      pluginHost.activateStartupPlugins();
    }),
  );
}

boot().catch((e) => {
  const root = document.getElementById('root');
  if (root) {
    const pre = document.createElement('pre');
    pre.className = 'boot-error';
    pre.textContent = `Opcode failed to start:\n${String(e?.stack ?? e)}`;
    root.replaceChildren(pre);
  }
  void ipc.appReady().catch(() => {});
});
