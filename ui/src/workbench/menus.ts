/**
 * The menu bar, Visual Studio style: File, Edit, View, Project, Build, Debug,
 * Tools, Window, Help. Every item runs a Command Bus command, so menus,
 * toolbars, keybindings, plugins and Claude all take the same path. Plugin
 * commands appear under Tools, one submenu per category.
 */
import { build, currentProfile } from '../build/build.ts';
import { commandList } from '../core/commands.ts';
import { CENTER_GROUP, isShowing } from '../core/layout.ts';
import { settings } from '../core/settings.ts';
import { debug, isActive } from '../debug/session.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { layout } from './layoutStore.ts';
import { titleOf } from './panels.ts';
import { toolbarVisible } from './toolbars.ts';

export interface CommandItem {
  kind?: 'command';
  /** `&` marks the access key (mnemonic): '&Save'. */
  label: string;
  command: string;
  args?: unknown;
  /** Shortcut to show when the key is not a keybinding (Monaco's own keys). */
  key?: string;
  /** Show the shortcut of this command instead (an equivalent one). */
  keyCommand?: string;
  enabled?: () => boolean;
  checked?: () => boolean;
  /** Draw `checked` as a radio dot (one of a set). */
  radio?: boolean;
}

export interface SubmenuItem {
  kind: 'submenu';
  label: string;
  items: () => MenuItem[];
  enabled?: () => boolean;
}

export type MenuItem = CommandItem | SubmenuItem | { kind: 'separator' };

export interface Menu {
  id: string;
  label: string;
  items: () => MenuItem[];
}

const SEP = { kind: 'separator' } as const;

// The labels of these three are translated here; those of submenus where they are written.
const cmd = (label: string, command: string, extra: Partial<CommandItem> = {}): CommandItem => ({
  label: tr(label),
  command,
  ...extra,
});
const editor = (label: string, id: string, key?: string): CommandItem => ({
  label: tr(label),
  command: 'editor.action',
  args: { id },
  key,
  enabled: () => !!activeDoc(),
});
const showWindow = (label: string, id: string, extra: Partial<CommandItem> = {}): CommandItem => ({
  label: tr(label),
  command: 'workbench.revealPanel',
  args: { panel: id },
  ...extra,
});

const stopped = () => debug.status === 'stopped';
const notDebugging = () => !isActive();
const hasDoc = () => !!activeDoc();
const building = () => !!build.running;

function enumItems(key: string, command: string): MenuItem[] {
  const values = (settings.state.schema[key]?.enum ?? []) as string[];
  return values.map((v) => ({
    label: v,
    command,
    args: { value: v },
    radio: true,
    checked: () => settings.state.values[key] === v,
  }));
}

function runProfileItems(): MenuItem[] {
  const profiles = build.info?.runProfiles ?? [];
  const items: MenuItem[] = profiles.map((p) => ({
    label: p.name,
    command: 'build.selectRunProfile',
    args: { profile: p.name },
    radio: true,
    checked: () => currentProfile() === p.name,
  }));
  if (items.length) items.push(SEP);
  items.push(cmd('Select Run Profile…', 'build.selectRunProfile'));
  return items;
}

const DEBUG_WINDOWS: [string, string, string][] = [
  [mark('&Breakpoints'), 'debug.showBreakpoints', 'breakpoints'],
  [mark('&Variables'), 'debug.showVariables', 'variables'],
  [mark('&Watch'), 'debug.showWatch', 'watch'],
  [mark('&Call Stack'), 'debug.showCallStack', 'callstack'],
  [mark('&Modules'), 'debug.showModules', 'modules'],
  [mark('&Registers'), 'debug.showRegisters', 'registers'],
  [mark('&Disassembly'), 'debug.showDisassembly', 'disassembly'],
  [mark('M&emory'), 'debug.showMemory', 'memory'],
  [mark('Raw &Stack'), 'debug.showRawStack', 'raw-stack'],
  [mark('Debug C&onsole'), 'debug.showConsole', 'debug-console'],
];

export function debugWindowItems(): MenuItem[] {
  return DEBUG_WINDOWS.map(([label, command, id]) => cmd(label, command, { checked: () => isShowing(layout, id) }));
}

/** Plugin commands, one submenu per category (or plugin). */
function pluginItems(): MenuItem[] {
  const groups = new Map<string, CommandItem[]>();
  for (const c of commandList()) {
    if (c.owner.kind !== 'plugin') continue;
    const name = c.category ?? c.owner.plugin;
    const list = groups.get(name) ?? [];
    list.push(cmd(c.title, c.id));
    groups.set(name, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, items]) => ({ kind: 'submenu', label: tr(name), items: () => items }));
}

function documentItems(): MenuItem[] {
  const center = layout.center.groups.find((g) => g.id === CENTER_GROUP) ?? layout.center.groups[0];
  const docs = center?.panels ?? [];
  return docs.slice(0, 20).map((id, i) => ({
    label: `${i < 9 ? `&${i + 1} ` : ''}${titleOf(id) ?? id}`,
    command: 'workbench.revealPanel',
    args: { panel: id },
    checked: () => center?.active === id,
  }));
}

export const MENUS: Menu[] = [
  {
    id: 'file',
    label: mark('&File'),
    items: () => [
      cmd('New &Project…', 'project.new'),
      cmd('&New File…', 'file.newFile'),
      cmd('New Fol&der…', 'file.newFolder'),
      SEP,
      cmd('Open F&older…', 'file.openFolder'),
      cmd('&Open File…', 'file.openFile'),
      cmd('&Go to File…', 'workbench.quickOpen'),
      SEP,
      cmd('&Save', 'file.save', { enabled: hasDoc }),
      cmd('Save A&ll', 'file.saveAll'),
      SEP,
      cmd('&Rename…', 'file.rename'),
      cmd('De&lete', 'file.delete'),
      SEP,
      cmd('&Close', 'workbench.closeActiveEditor'),
      cmd('Close All Doc&uments', 'workbench.closeAllEditors'),
      SEP,
      cmd('E&xit', 'window.close', { key: 'alt+f4' }),
    ],
  },
  {
    id: 'edit',
    label: mark('&Edit'),
    items: () => [
      editor('&Undo', 'undo', 'ctrl+z'),
      editor('&Redo', 'redo', 'ctrl+y'),
      SEP,
      editor('Cu&t', 'editor.action.clipboardCutAction', 'ctrl+x'),
      editor('&Copy', 'editor.action.clipboardCopyAction', 'ctrl+c'),
      editor('&Paste', 'editor.action.clipboardPasteAction', 'ctrl+v'),
      editor('Select &All', 'editor.action.selectAll', 'ctrl+a'),
      SEP,
      editor('&Find…', 'actions.find', 'ctrl+f'),
      editor('R&eplace…', 'editor.action.startFindReplaceAction', 'ctrl+h'),
      cmd('F&ind in Files…', 'workbench.showSearch'),
      SEP,
      {
        kind: 'submenu',
        label: tr('Re&factor'),
        items: () => [
          cmd('&Refactor…', 'refactor.quickActions', { enabled: hasDoc }),
          cmd('Re&name Symbol…', 'refactor.renameInline', { enabled: hasDoc, key: 'f2' }),
          cmd('Rename or &Move File…', 'refactor.renameFile', { enabled: hasDoc }),
          cmd('Safe &Delete', 'refactor.safeDelete', { enabled: hasDoc, key: 'alt+delete' }),
          cmd('Extract &Variable…', 'refactor.extractVariable', { enabled: hasDoc, key: 'ctrl+alt+v' }),
          cmd('Extract Func&tion…', 'refactor.extractFunction', { enabled: hasDoc, key: 'ctrl+r ctrl+m' }),
          cmd('Replace Literal &with Constant…', 'refactor.introduceConstant', { enabled: hasDoc }),
          cmd('&Inline', 'refactor.inline', { enabled: hasDoc, key: 'ctrl+r ctrl+i' }),
          cmd('Change Si&gnature…', 'refactor.changeSignature', { enabled: hasDoc, key: 'ctrl+r ctrl+s' }),
          cmd('Introduce Parameter O&bject…', 'refactor.introduceParameterObject', { enabled: hasDoc }),
          {
            kind: 'submenu',
            label: tr('C&lass Members'),
            items: () => [
              cmd('Make &Static', 'refactor.makeStatic', { enabled: hasDoc }),
              cmd('Make &Const', 'refactor.makeConst', { enabled: hasDoc }),
              cmd('Convert to &Free Function', 'refactor.toFreeFunction', { enabled: hasDoc }),
              cmd('Convert to &Member Function', 'refactor.toMemberFunction', { enabled: hasDoc }),
              cmd('&Encapsulate Field…', 'refactor.encapsulateField', { enabled: hasDoc }),
              SEP,
              cmd('Extract &Interface…', 'refactor.extractInterface', { enabled: hasDoc }),
              cmd('Extract Su&perclass…', 'refactor.extractSuperclass', { enabled: hasDoc }),
              cmd('Extract Cl&ass…', 'refactor.extractClass', { enabled: hasDoc }),
              cmd('Pull Members &Up…', 'refactor.pullMembersUp', { enabled: hasDoc }),
              cmd('Push Members &Down…', 'refactor.pushMembersDown', { enabled: hasDoc }),
            ],
          },
          {
            kind: 'submenu',
            label: tr('Macros and C Lin&kage'),
            items: () => [
              cmd('Macro to C&onstant…', 'refactor.macroToConstant', { enabled: hasDoc }),
              cmd('Macro to &Function', 'refactor.macroToFunction', { enabled: hasDoc }),
              cmd('Add &Const to Pointer Parameters', 'refactor.constPointerParameters', { enabled: hasDoc }),
              cmd('Make Definitions File-&Local', 'refactor.makeFileLocal', { enabled: hasDoc }),
              cmd('Struct to Opaque &Handle…', 'refactor.opaqueStruct', { enabled: hasDoc }),
            ],
          },
          cmd('Move Definition to &Source', 'refactor.moveToSource', { enabled: hasDoc }),
          cmd('Move Definition to &Header', 'refactor.moveToHeader', { enabled: hasDoc }),
          cmd('Move to &File…', 'refactor.moveToFile', { enabled: hasDoc }),
          cmd('Move to N&amespace…', 'refactor.moveToNamespace', { enabled: hasDoc }),
          cmd('&Create Matching Header/Source', 'refactor.createMatching', { enabled: hasDoc }),
          SEP,
          cmd('&Undo Refactoring', 'refactor.undo'),
          cmd('R&edo Refactoring', 'refactor.redo'),
          SEP,
          cmd('Show Refactoring &Preview', 'refactor.showPreview'),
          cmd('Restart Refact&oring Engine', 'refactor.restartEngine'),
        ],
      },
      SEP,
      editor('&Go to Line…', 'editor.action.gotoLine', 'ctrl+g'),
      editor('Go to S&ymbol…', 'editor.action.quickOutline'),
      editor('Go to &Definition', 'editor.action.revealDefinition', 'f12'),
      SEP,
      {
        kind: 'submenu',
        label: tr('Ad&vanced'),
        enabled: hasDoc,
        items: () => [
          editor('&Format Document', 'editor.action.formatDocument'),
          editor('Toggle Line &Comment', 'editor.action.commentLine', 'ctrl+/'),
          editor('&Comment Selection', 'editor.action.addCommentLine'),
          editor('&Uncomment Selection', 'editor.action.removeCommentLine'),
          SEP,
          cmd('Change &Language Mode…', 'editor.changeLanguage', { enabled: hasDoc }),
        ],
      },
    ],
  },
  {
    id: 'view',
    label: mark('&View'),
    items: () => [
      cmd('&Explorer', 'workbench.showExplorer'),
      cmd('&Search', 'workbench.showSearch'),
      cmd('&Packages', 'packages.show'),
      cmd('Pl&ugins', 'workbench.showPlugins'),
      cmd('Clau&de', 'claude.show'),
      SEP,
      cmd('&Output', 'workbench.showOutput'),
      cmd('&Build Log', 'build.showLog'),
      cmd('Error &List (Problems)', 'workbench.showProblems'),
      showWindow('&Terminal', 'terminal', { keyCommand: 'terminal.toggle' }),
      { kind: 'submenu', label: tr('Debu&g Windows'), items: debugWindowItems },
      SEP,
      {
        kind: 'submenu',
        label: tr('Tool&bars'),
        items: () => [
          cmd('&Standard', 'workbench.toggleToolbar', {
            args: { toolbar: 'standard' },
            checked: () => toolbarVisible('standard'),
          }),
          cmd('&Build', 'workbench.toggleToolbar', {
            args: { toolbar: 'build' },
            checked: () => toolbarVisible('build'),
          }),
          cmd('&Debug', 'workbench.toggleToolbar', {
            args: { toolbar: 'debug' },
            checked: () => toolbarVisible('debug'),
          }),
        ],
      },
      cmd('&Left Dock', 'workbench.toggleSidebar', {
        checked: () => layout.left.visible && layout.left.groups.length > 0,
      }),
      cmd('&Right Dock', 'workbench.toggleAuxiliaryBar', {
        checked: () => layout.right.visible && layout.right.groups.length > 0,
      }),
      cmd('Botto&m Dock', 'workbench.togglePanel', {
        checked: () => layout.bottom.visible && layout.bottom.groups.length > 0,
      }),
      SEP,
      cmd('Zoom &In', 'workbench.zoomIn'),
      cmd('Zoom O&ut', 'workbench.zoomOut'),
      cmd('Reset &Zoom', 'workbench.zoomReset'),
    ],
  },
  {
    id: 'project',
    label: mark('&Project'),
    items: () => [
      cmd('New &Project…', 'project.new'),
      SEP,
      cmd('&Configure', 'build.configure', { enabled: () => !building() }),
      cmd('Configure (&Fresh)', 'build.configureFresh', { enabled: () => !building() }),
      SEP,
      { kind: 'submenu', label: tr('&Run Profile'), items: runProfileItems },
      cmd('Program &Arguments…', 'debug.setProgramArguments'),
      SEP,
      cmd('Manage Pac&kages…', 'packages.show'),
      cmd('R&estore Packages', 'packages.restore'),
      cmd('&Include Paths && Libraries…', 'packages.showIncludePaths'),
      cmd('Install &vcpkg', 'packages.installVcpkg'),
    ],
  },
  {
    id: 'build',
    label: mark('&Build'),
    items: () => [
      cmd('&Build', 'build.build', { enabled: () => !building() }),
      cmd('&Rebuild', 'build.rebuild', { enabled: () => !building() }),
      cmd('&Clean', 'build.clean', { enabled: () => !building() }),
      cmd('Build Current &File Only', 'build.buildFile', { enabled: () => !building() && hasDoc() }),
      cmd('Ca&ncel', 'build.cancel', { enabled: building }),
      SEP,
      {
        kind: 'submenu',
        label: tr('C&onfiguration'),
        items: () => enumItems('build.configuration', 'workbench.selectConfiguration'),
      },
      {
        kind: 'submenu',
        label: tr('&Platform'),
        items: () => enumItems('build.architecture', 'workbench.selectArchitecture'),
      },
      SEP,
      cmd('View &Assembly Output', 'build.viewAssembly', { enabled: hasDoc }),
      cmd('View Assembly Output (A&T&&T)', 'build.viewAssemblyAtt', { enabled: hasDoc }),
      cmd('View &Preprocessed Output', 'build.viewPreprocessed', { enabled: hasDoc }),
      cmd('&Save Assembly Output as GAS File', 'build.saveAssemblyAsGas', { enabled: hasDoc }),
      cmd('View &Object/PE Info…', 'build.viewObjectInfo'),
      SEP,
      cmd('Build &Log', 'build.showLog'),
    ],
  },
  {
    id: 'debug',
    label: mark('&Debug'),
    items: () => [
      { kind: 'submenu', label: tr('&Windows'), items: debugWindowItems },
      SEP,
      isActive() ? cmd('&Continue', 'debug.continue', { enabled: stopped }) : cmd('&Start Debugging', 'debug.start'),
      cmd('Start and Stop at &main', 'debug.startAtMain', { enabled: notDebugging }),
      cmd('Start &Without Debugging', 'build.run', { enabled: notDebugging }),
      cmd('Run Without &Building', 'build.runWithoutBuilding', { enabled: notDebugging }),
      cmd('Attac&h to Process…', 'debug.attach', { enabled: notDebugging }),
      SEP,
      cmd('Brea&k All', 'debug.pause', { enabled: () => debug.status === 'running' }),
      cmd('Stop D&ebugging', 'debug.stop', { enabled: isActive }),
      cmd('&Restart', 'debug.restart', { enabled: isActive }),
      SEP,
      cmd('Step &Into', 'debug.stepInto', { enabled: stopped }),
      cmd('Step &Over', 'debug.stepOver', { enabled: stopped }),
      cmd('Step Ou&t', 'debug.stepOut', { enabled: stopped }),
      cmd('Run to C&ursor', 'debug.runToCursor', { enabled: stopped }),
      cmd('Set &Next Statement', 'debug.setNextStatement', { enabled: stopped }),
      cmd('Step by I&nstruction', 'debug.toggleInstructionStepping', { checked: () => debug.instructionStepping }),
      SEP,
      cmd('Toggle Brea&kpoint', 'debug.toggleBreakpoint', { enabled: hasDoc }),
      cmd('&Evaluate Expression…', 'debug.evaluate', { enabled: stopped }),
      SEP,
      cmd('Program &Arguments…', 'debug.setProgramArguments'),
    ],
  },
  {
    id: 'tools',
    label: mark('&Tools'),
    items: () => {
      const plugins = pluginItems();
      return [
        cmd('&Toolchain Setup…', 'toolchains.setup'),
        cmd('New &Terminal', 'terminal.new'),
        cmd('Open &MSYS2 Shell', 'terminal.newMsys2'),
        SEP,
        {
          kind: 'submenu',
          label: tr('&Claude'),
          items: () => [
            cmd('&Show Claude', 'claude.show'),
            cmd('&New Chat', 'claude.newChat'),
            SEP,
            cmd('Ask about This &Selection', 'claude.askSelection'),
            cmd('Ask about This Compiler &Error', 'claude.askError'),
            cmd('Ask about This &Crash', 'claude.askCrash'),
            cmd('E&xplain This Instruction Sequence', 'claude.explainInstructions'),
            cmd('Con&vert NASM ↔ GAS', 'claude.convertAsm'),
            SEP,
            cmd('New &Plugin with Claude…', 'claude.newPlugin'),
            SEP,
            cmd('&Install Claude Code', 'claude.install'),
            cmd('Sign &In to Claude Code', 'claude.signIn'),
          ],
        },
        {
          kind: 'submenu',
          label: tr('&Plugins'),
          items: () => [
            cmd('&Manage Plugins', 'workbench.showPlugins'),
            SEP,
            cmd('Install from &File…', 'plugins.install'),
            cmd('Install from &URL…', 'plugins.installFromUrl'),
            cmd('Install from &Git Repository…', 'plugins.installFromGit'),
            SEP,
            cmd('&Reload Plugin…', 'plugins.reload'),
            cmd('Rescan Plu&gins', 'plugins.rescan'),
            cmd('Show Plugin &Log…', 'plugins.showLog'),
            cmd('Run Plugin &Tests…', 'plugins.runTests'),
            cmd('&Bisect Plugins…', 'plugins.bisect'),
          ],
        },
        ...(plugins.length ? [SEP, ...plugins] : []),
        SEP,
        cmd('Restart &Language Servers', 'languageServers.restart'),
        SEP,
        cmd('&Keyboard Shortcuts…', 'keybindings.open'),
        cmd('Color T&heme…', 'workbench.selectTheme'),
        cmd('&Edit Theme…', 'theme.edit'),
        cmd('&Import Theme…', 'theme.import'),
        cmd('&Window Material…', 'workbench.selectMaterial'),
        SEP,
        cmd('&Options…', 'workbench.openSettings'),
        cmd('Open Settings &Folder', 'app.openSettingsFolder'),
      ];
    },
  },
  {
    id: 'window',
    label: mark('&Window'),
    items: () => {
      const docs = documentItems();
      return [
        cmd('&Move Window…', 'workbench.movePanel'),
        cmd('&Close Document', 'workbench.closeActiveEditor'),
        cmd('Close &All Documents', 'workbench.closeAllEditors'),
        SEP,
        cmd('&Reset Window Layout', 'workbench.resetLayout'),
        cmd('Clear &Notifications', 'notifications.clearAll'),
        ...(docs.length ? [SEP, ...docs] : []),
      ];
    },
  },
  {
    id: 'help',
    label: mark('&Help'),
    items: () => [
      cmd('&Welcome', 'workbench.showWelcome'),
      cmd('&Keyboard Shortcuts', 'keybindings.open'),
      SEP,
      cmd('Check for &Updates', 'updates.check'),
      cmd('&Reload Window', 'workbench.reloadWindow'),
      SEP,
      cmd('&About Opcode', 'help.about'),
    ],
  },
];

/** The label without `&` markers (`&&` is a literal &). */
export function plainLabel(label: string): string {
  return label.replace(/&(&?)/g, '$1');
}

/** The access key of a label, lowercase, if it has one. */
export function mnemonicOf(label: string): string | undefined {
  const m = /&([^&])/.exec(label.replace(/&&/g, ''));
  return m?.[1]?.toLowerCase();
}
