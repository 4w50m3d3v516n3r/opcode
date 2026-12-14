import './styles/fonts.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/panels.css';

import { lazy } from 'solid-js';
import { render } from 'solid-js/web';
import { App } from './App.tsx';
import { registerUiCommands, setCommands, startCommandListener } from './core/commands.ts';
import { ipc } from './core/ipc.ts';
import { log } from './core/log.ts';
import { notify } from './core/notifications.ts';
import { setAppPaths } from './core/paths.ts';
import { settings } from './core/settings.ts';
import { monacoIfLoaded } from './editor/monaco.ts';
import { OutputPanel } from './panels/OutputPanel.tsx';
import './editor/editor.css';
import './refactor/refactor.css';
import { language, languageFor, setLanguage, tr } from './i18n/i18n.ts';
import { initLsp } from './lsp/manager.ts';
import { PluginsPanel } from './panels/PluginsPanel.tsx';
import { SettingsPanel } from './panels/SettingsPanel.tsx';
import { Welcome } from './panels/Welcome.tsx';
import { pluginHost } from './plugins/host.ts';
import { ProblemsPanel } from './problems/ProblemsPanel.tsx';
import { initRefactorEditor, refactorCommands } from './refactor/commands.ts';
import { discardPreview, PREVIEW_PANEL } from './refactor/refactor.ts';
import { initAppearance } from './workbench/appearance.ts';
import { workbenchCommands } from './workbench/commands.ts';
import { editorCommands } from './workbench/editorCommands.ts';
import { installKeyListener } from './workbench/keys.ts';
import { layoutActions } from './workbench/layoutStore.ts';
import { registerPanel } from './workbench/panels.ts';
import { applyPlugins } from './workbench/state.ts';
import { Explorer } from './workspace/Explorer.tsx';
import { SearchPanel } from './workspace/SearchPanel.tsx';
import { initWorkspace } from './workspace/workspace.ts';
import './toolchains/setup.css';
import { initSetup, refreshStatus } from './toolchains/setup.ts';
import './build/build.css';
import { BuildLog } from './build/BuildLog.tsx';
import { initBuild } from './build/build.ts';
import { buildCommands } from './build/commands.ts';
import './debug/debug.css';
import { initBreakpoints } from './debug/breakpoints.ts';
import { debugCommands } from './debug/commands.ts';
import { DebugConsole } from './debug/DebugConsole.tsx';
import { BreakpointsPanel, CallStackPanel, ModulesPanel, VariablesPanel, WatchPanel } from './debug/DebugViews.tsx';
import { initDebugEditor } from './debug/editor.ts';
import './packages/packages.css';
import './claude/claude.css';
import { claudeApi } from './claude/api.ts';
import { claudeCommands } from './claude/flows.ts';
import { initMcpTools } from './claude/mcpTools.ts';
import { onEvent as onClaudeEvent } from './claude/session.ts';
import { initDebug } from './debug/session.ts';
import { packageCommands } from './packages/commands.ts';
import { reviewClosed } from './packages/packages.ts';
import { pluginManagerCommands } from './plugins/manager.ts';
import { themeCommands } from './themes/commands.ts';
import { checkOnStartup, updateCommands } from './workbench/updates.ts';
import './themes/themes.css';

// Heavy panels load on first show (xterm.js is ~300 KB), keeping cold start lean.
const TerminalPanel = lazy(() => import('./terminal/TerminalPanel.tsx').then((m) => ({ default: m.TerminalPanel })));
const SetupWizard = lazy(() => import('./toolchains/SetupWizard.tsx').then((m) => ({ default: m.SetupWizard })));
const NewProject = lazy(() => import('./build/NewProject.tsx').then((m) => ({ default: m.NewProject })));
const CodeView = lazy(() => import('./build/CodeView.tsx').then((m) => ({ default: m.CodeView })));
const RegistersView = lazy(() => import('./debug/RegistersView.tsx').then((m) => ({ default: m.RegistersView })));
const DisassemblyView = lazy(() => import('./debug/DisassemblyView.tsx').then((m) => ({ default: m.DisassemblyView })));
const MemoryView = lazy(() => import('./debug/MemoryView.tsx').then((m) => ({ default: m.MemoryView })));
const StackView = lazy(() => import('./debug/StackView.tsx').then((m) => ({ default: m.StackView })));
const PackagesPanel = lazy(() => import('./packages/PackagesPanel.tsx').then((m) => ({ default: m.PackagesPanel })));
const ReviewChanges = lazy(() => import('./packages/ReviewChanges.tsx').then((m) => ({ default: m.ReviewChanges })));
const IncludePaths = lazy(() => import('./packages/IncludePaths.tsx').then((m) => ({ default: m.IncludePaths })));
const ClaudePanel = lazy(() => import('./claude/ClaudePanel.tsx').then((m) => ({ default: m.ClaudePanel })));
const NewPlugin = lazy(() => import('./claude/NewPlugin.tsx').then((m) => ({ default: m.NewPlugin })));
const KeybindingEditor = lazy(() =>
  import('./workbench/KeybindingEditor.tsx').then((m) => ({ default: m.KeybindingEditor })),
);
const ThemeEditor = lazy(() => import('./themes/ThemeEditor.tsx').then((m) => ({ default: m.ThemeEditor })));
const RefactorPreview = lazy(() => import('./refactor/PreviewPanel.tsx').then((m) => ({ default: m.PreviewPanel })));
const PeInfoView = lazy(() => import('./build/PeInfoView.tsx').then((m) => ({ default: m.PeInfoView })));

function registerPanels(): void {
  registerPanel({
    id: PREVIEW_PANEL,
    title: 'Refactoring Preview',
    icon: 'files',
    // A document tab: the side-by-side diff needs the width.
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    onClosed: discardPreview,
    component: () => RefactorPreview(),
  });
  registerPanel({
    id: 'new-project',
    title: 'New Project',
    icon: 'newFile',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => NewProject(),
  });
  registerPanel({
    id: 'code-view',
    title: 'Assembly / Preprocessed',
    icon: 'chip',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => CodeView(),
  });
  registerPanel({
    id: 'pe-info',
    title: 'Object Info',
    icon: 'packages',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => PeInfoView(),
  });
  registerPanel({
    id: 'build-log',
    title: 'Build',
    icon: 'output',
    defaultZone: 'bottom',
    component: BuildLog,
    defaultGroup: 'bottom.output',
  });
  registerPanel({
    id: 'toolchain-setup',
    title: 'Toolchain Setup',
    icon: 'chip',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => SetupWizard(),
  });
  registerPanel({
    id: 'explorer',
    title: 'Explorer',
    icon: 'files',
    defaultZone: 'left',
    component: Explorer,
  });
  registerPanel({
    id: 'search',
    title: 'Search',
    icon: 'search',
    defaultZone: 'left',
    component: SearchPanel,
  });
  // Debug windows: Debug > Windows opens them; the debug layout (switched to
  // while debugging) shows the main ones next to the Output.
  registerPanel({
    id: 'callstack',
    title: 'Call Stack',
    icon: 'layout',
    defaultZone: 'right',
    openByDefault: false,
    component: CallStackPanel,
    defaultGroup: 'right.debug',
    debug: { open: true },
  });
  registerPanel({
    id: 'breakpoints',
    title: 'Breakpoints',
    icon: 'debug',
    defaultZone: 'right',
    openByDefault: false,
    component: BreakpointsPanel,
    defaultGroup: 'right.debug',
    debug: { open: true },
  });
  registerPanel({
    id: 'modules',
    title: 'Modules',
    icon: 'packages',
    defaultZone: 'right',
    openByDefault: false,
    component: ModulesPanel,
    defaultGroup: 'right.debug',
    debug: {},
  });
  registerPanel({
    id: 'variables',
    title: 'Variables',
    icon: 'debug',
    defaultZone: 'bottom',
    openByDefault: false,
    component: VariablesPanel,
    defaultGroup: 'bottom.locals',
    debug: { open: true },
  });
  registerPanel({
    id: 'watch',
    title: 'Watch',
    icon: 'search',
    defaultZone: 'bottom',
    openByDefault: false,
    component: WatchPanel,
    defaultGroup: 'bottom.locals',
    debug: { open: true },
  });
  registerPanel({
    id: 'registers',
    title: 'Registers',
    icon: 'chip',
    defaultZone: 'right',
    openByDefault: false,
    component: () => RegistersView(),
    defaultGroup: 'right.cpu',
    debug: { open: true },
  });
  registerPanel({
    id: 'raw-stack',
    title: 'Raw Stack',
    icon: 'layout',
    defaultZone: 'right',
    openByDefault: false,
    component: () => StackView(),
    defaultGroup: 'right.cpu',
    debug: {},
  });
  registerPanel({
    id: 'disassembly',
    title: 'Disassembly',
    icon: 'chip',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => DisassemblyView(),
  });
  registerPanel({
    id: 'memory',
    title: 'Memory',
    icon: 'packages',
    defaultZone: 'bottom',
    openByDefault: false,
    component: () => MemoryView(),
    defaultGroup: 'bottom.locals',
    debug: {},
  });
  registerPanel({
    id: 'debug-console',
    title: 'Debug Console',
    icon: 'output',
    defaultZone: 'bottom',
    component: DebugConsole,
    defaultGroup: 'bottom.output',
    debug: { group: 'bottom.console', open: true },
  });
  registerPanel({
    id: 'packages',
    title: 'Packages',
    icon: 'packages',
    defaultZone: 'left',
    component: () => PackagesPanel(),
  });
  registerPanel({
    id: 'package-review',
    title: 'Review Changes',
    icon: 'packages',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    onClosed: reviewClosed,
    component: () => ReviewChanges(),
  });
  registerPanel({
    id: 'include-paths',
    title: 'Include Paths & Libraries',
    icon: 'folder',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => IncludePaths(),
  });
  registerPanel({
    id: 'claude',
    title: 'Claude',
    icon: 'command',
    defaultZone: 'right',
    openByDefault: false,
    component: () => ClaudePanel(),
    defaultGroup: 'right.main',
  });
  registerPanel({
    id: 'new-plugin',
    title: 'New Plugin with Claude',
    icon: 'plugins',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => NewPlugin(),
  });
  registerPanel({
    id: 'keybindings',
    title: 'Keyboard Shortcuts',
    icon: 'command',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => KeybindingEditor(),
  });
  registerPanel({
    id: 'theme-editor',
    title: 'Theme Editor',
    icon: 'theme',
    defaultZone: 'center',
    closable: true,
    openByDefault: false,
    component: () => ThemeEditor(),
  });
  registerPanel({
    id: 'plugins',
    title: 'Plugins',
    icon: 'plugins',
    defaultZone: 'left',
    component: PluginsPanel,
  });
  registerPanel({
    id: 'output',
    title: 'Output',
    icon: 'output',
    defaultZone: 'bottom',
    defaultGroup: 'bottom.output',
    component: OutputPanel,
  });
  registerPanel({
    id: 'problems',
    title: 'Problems',
    icon: 'problems',
    defaultZone: 'bottom',
    component: ProblemsPanel,
    defaultGroup: 'bottom.output',
  });
  registerPanel({
    id: 'terminal',
    title: 'Terminal',
    icon: 'output',
    defaultZone: 'bottom',
    component: () => TerminalPanel(),
    defaultGroup: 'bottom.output',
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

async function changeLanguage(): Promise<void> {
  const next = languageFor(settings.get('ui.language'));
  if (next === language()) return;
  await setLanguage(next);
  // The editor component takes its texts once, when it loads.
  if (monacoIfLoaded())
    notify({
      message: tr('The language of the interface has changed'),
      detail: tr('The editor’s own texts (find box, command palette) follow after Help > Reload Window.'),
      severity: 'info',
    });
}

async function boot(): Promise<void> {
  const t0 = performance.now();
  const [, b] = await Promise.all([ipc.webviewReset(), ipc.bootstrap()]);

  settings.load(b.settings);
  await setLanguage(languageFor(settings.get('ui.language')));
  // Not with the work after the first frame: a covered window may wait long for that.
  settings.onChange((keys) => {
    if (keys.includes('ui.language')) void changeLanguage();
  });
  setAppPaths(b.paths);
  setCommands(b.commands);
  registerPanels();
  layoutActions.init(settings.get('workbench.layout'));
  await applyPlugins(b.plugins);

  await Promise.all([
    startCommandListener(),
    registerUiCommands([
      ...workbenchCommands,
      ...editorCommands,
      ...refactorCommands,
      ...buildCommands,
      ...debugCommands,
      ...packageCommands,
      ...pluginManagerCommands,
      ...claudeCommands,
      ...themeCommands,
      ...updateCommands,
    ]),
    initWorkspace(b.workspace),
    initMcpTools(),
    claudeApi.onEvent(onClaudeEvent),
    initLsp(),
    initRefactorEditor(),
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
      // First run (or a broken/changed toolchain): open Toolchain Setup (spec section 5).
      void initSetup()
        .then((s) => {
          if (!b.bench && s.quick.state !== 'ready' && settings.get<boolean>('toolchains.showSetupOnStartup'))
            layoutActions.reveal('toolchain-setup');
        })
        .catch((e) => log.error(`toolchain status: ${e}`));
      void initBuild();
      checkOnStartup();
      void initDebug();
      initDebugEditor();
      initBreakpoints();
      settings.onChange((keys) => {
        if (keys.includes('build.architecture')) void refreshStatus();
      });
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
