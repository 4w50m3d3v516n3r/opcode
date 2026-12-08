/**
 * The toolbar tray under the menu bar, Visual Studio style: the Standard
 * toolbar (files, edit, configuration, platform, run profile, arguments,
 * Start), the Build toolbar and the Debug toolbar. View > Toolbars shows or
 * hides each one. Every button runs a Command Bus command.
 */
import { For, type JSX, Show } from 'solid-js';
import { build, currentProfile } from '../build/build.ts';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { settings } from '../core/settings.ts';
import { profileArgs, programArgsText, setProgramArgsText } from '../debug/programArgs.ts';
import { debug, isActive, profileLabel, setInstructionStepping } from '../debug/session.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { keyFor } from '../workbench/keys.ts';
import { debugWindowItems, type MenuItem } from '../workbench/menus.ts';
import { toolbarVisible } from '../workbench/toolbars.ts';
import { Icon, type IconName } from './Icon.tsx';
import { DropdownButton } from './Menu.tsx';

function tip(label: string, cmd?: string, args?: unknown, hint?: string): string {
  const k = (cmd ? keyFor(cmd, args) : undefined) ?? hint;
  return k ? `${label} (${formatKey(k)})` : label;
}

function Btn(props: {
  cmd: string;
  args?: unknown;
  label: string;
  icon: IconName;
  disabled?: boolean;
  id: string;
  text?: string;
  hint?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      class="tbar-btn"
      classList={{ 'with-text': !!props.text }}
      title={tip(props.label, props.cmd, props.args, props.hint)}
      aria-label={props.label}
      disabled={props.disabled}
      // Keep the editor focused: Undo, Save and Run to Cursor act on it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => run(props.cmd, props.args)}
      data-action={props.id}
    >
      <Icon name={props.icon} size={16} />
      <Show when={props.text}>
        <span>{props.text}</span>
      </Show>
    </button>
  );
}

const Sep = () => <span class="tbar-sep" />;

function Toolbar(props: { label: string; id: string; children: JSX.Element }): JSX.Element {
  return (
    <div class="toolbar" role="toolbar" aria-label={props.label} data-toolbar={props.id}>
      <span class="tbar-grip" aria-hidden="true" />
      {props.children}
    </div>
  );
}

function SettingCombo(props: { key: string; cmd: string; label: string; id: string; width: string }): JSX.Element {
  const values = () => (settings.state.schema[props.key]?.enum ?? []) as string[];
  return (
    <select
      class="tbar-combo"
      style={{ width: props.width }}
      title={props.label}
      aria-label={props.label}
      data-action={props.id}
      value={String(settings.state.values[props.key] ?? '')}
      onChange={(e) => void run(props.cmd, { value: e.currentTarget.value })}
    >
      <For each={values()}>
        {(v) => (
          <option value={v} selected={settings.state.values[props.key] === v}>
            {v}
          </option>
        )}
      </For>
    </select>
  );
}

function ProfileCombo(): JSX.Element {
  const profiles = () => build.info?.runProfiles ?? [];
  return (
    <select
      class="tbar-combo tbar-profile"
      title="Run profile: what Start and Run launch"
      aria-label="Run profile"
      data-action="run-profile"
      disabled={profiles().length === 0}
      value={currentProfile() ?? ''}
      onChange={(e) => void run('build.selectRunProfile', { profile: e.currentTarget.value })}
    >
      <Show when={profiles().length > 0} fallback={<option value="">{profileLabel()}</option>}>
        <For each={profiles()}>
          {(p) => (
            <option value={p.name} selected={currentProfile() === p.name}>
              {p.name}
            </option>
          )}
        </For>
      </Show>
    </select>
  );
}

function ArgsField(): JSX.Element {
  const hint = () => {
    const a = profileArgs();
    return a.length ? a.join(' ') : 'Arguments';
  };
  return (
    <input
      class="input tbar-args"
      type="text"
      spellcheck={false}
      value={programArgsText()}
      placeholder={hint()}
      title={
        'Command-line arguments for the program (Start, Restart and Run).\n' +
        'Quote arguments with spaces: "my file.txt". Empty uses the run profile’s arguments.\n' +
        'Changes apply the next time the program starts.'
      }
      aria-label="Program arguments"
      onChange={(e) => setProgramArgsText(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          setProgramArgsText(e.currentTarget.value);
          e.currentTarget.blur();
        }
      }}
      data-action="program-args"
    />
  );
}

const START_ITEMS = (): MenuItem[] => [
  { label: '&Start Debugging', command: 'debug.start', enabled: () => !isActive() },
  { label: 'Start and Stop at &main', command: 'debug.startAtMain', enabled: () => !isActive() },
  { label: 'Start &Without Debugging', command: 'build.run', enabled: () => !isActive() },
  { label: 'Run Without &Building', command: 'build.runWithoutBuilding', enabled: () => !isActive() },
  { kind: 'separator' },
  { label: 'Attac&h to Process…', command: 'debug.attach', enabled: () => !isActive() },
];

function StandardToolbar(): JSX.Element {
  const noDoc = () => !activeDoc();
  const stopped = () => debug.status === 'stopped';
  return (
    <Toolbar label="Standard" id="standard">
      <Btn cmd="project.new" label="New Project…" icon="newFile" id="new-project" />
      <Btn cmd="file.openFolder" label="Open Folder…" icon="folderOpen" id="open-folder" />
      <Btn cmd="file.openFile" label="Open File…" icon="files" id="open-file" />
      <Sep />
      <Btn cmd="file.save" label="Save" icon="save" id="save" disabled={noDoc()} />
      <Btn cmd="file.saveAll" label="Save All" icon="saveAll" id="save-all" />
      <Sep />
      <Btn
        cmd="editor.action"
        args={{ id: 'undo' }}
        label="Undo"
        icon="undo"
        id="undo"
        disabled={noDoc()}
        hint="ctrl+z"
      />
      <Btn
        cmd="editor.action"
        args={{ id: 'redo' }}
        label="Redo"
        icon="redo"
        id="redo"
        disabled={noDoc()}
        hint="ctrl+y"
      />
      <Sep />
      <SettingCombo
        key="build.configuration"
        cmd="workbench.selectConfiguration"
        label="Solution configuration"
        id="configuration"
        width="104px"
      />
      <SettingCombo
        key="build.architecture"
        cmd="workbench.selectArchitecture"
        label="Target platform"
        id="architecture"
        width="64px"
      />
      <Sep />
      <ProfileCombo />
      <ArgsField />
      <Show
        when={isActive()}
        fallback={<Btn cmd="debug.start" label="Start Debugging" icon="play" id="start" text="Start" />}
      >
        <Btn cmd="debug.continue" label="Continue" icon="play" disabled={!stopped()} id="continue" text="Continue" />
      </Show>
      <DropdownButton label="More ways to start" items={START_ITEMS} class="tbar-btn tbar-drop" id="start-menu">
        <Icon name="chevronDown" size={12} />
      </DropdownButton>
      <Btn cmd="build.run" label="Start Without Debugging" icon="runNoDebug" disabled={isActive()} id="run" />
    </Toolbar>
  );
}

function BuildToolbar(): JSX.Element {
  const busy = () => !!build.running;
  return (
    <Toolbar label="Build" id="build">
      <Btn cmd="build.build" label="Build" icon="build" id="build" disabled={busy()} />
      <Btn cmd="build.rebuild" label="Rebuild" icon="rebuild" id="rebuild" disabled={busy()} />
      <Btn cmd="build.clean" label="Clean" icon="clean" id="clean" disabled={busy()} />
      <Btn cmd="build.cancel" label="Cancel Build" icon="cancel" id="cancel-build" disabled={!busy()} />
    </Toolbar>
  );
}

function DebugToolbar(): JSX.Element {
  const stopped = () => debug.status === 'stopped';
  const running = () => debug.status === 'running';
  return (
    <Toolbar label="Debug" id="debug">
      <Btn cmd="debug.pause" label="Break All" icon="pause" disabled={!running()} id="pause" />
      <Btn cmd="debug.stop" label="Stop Debugging" icon="stop" disabled={!isActive()} id="stop" />
      <Btn cmd="debug.restart" label="Restart" icon="restart" disabled={!isActive()} id="restart" />
      <Sep />
      <Btn cmd="debug.stepInto" label="Step Into" icon="stepInto" disabled={!stopped()} id="step-into" />
      <Btn cmd="debug.stepOver" label="Step Over" icon="stepOver" disabled={!stopped()} id="step-over" />
      <Btn cmd="debug.stepOut" label="Step Out" icon="stepOut" disabled={!stopped()} id="step-out" />
      <Btn cmd="debug.runToCursor" label="Run to Cursor" icon="runCursor" disabled={!stopped()} id="run-to-cursor" />
      <button
        type="button"
        class="tbar-btn tbar-toggle"
        classList={{ on: debug.instructionStepping }}
        title={tip('Step by instruction instead of by source line', 'debug.toggleInstructionStepping')}
        aria-label="asm: step by instruction"
        aria-pressed={debug.instructionStepping}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setInstructionStepping(!debug.instructionStepping)}
        data-action="toggle-instruction"
      >
        <span class="tbar-mono">asm</span>
      </button>
      <Sep />
      <DropdownButton label="Debug windows" items={debugWindowItems} class="tbar-btn with-text" id="windows">
        <Icon name="windows" size={16} />
        <span>Windows</span>
        <Icon name="chevronDown" size={11} />
      </DropdownButton>
    </Toolbar>
  );
}

export function Toolbars(): JSX.Element {
  const any = () => toolbarVisible('standard') || toolbarVisible('build') || toolbarVisible('debug');
  return (
    <Show when={any()}>
      <div class="toolbar-tray" data-debug-toolbar={debug.status} data-debug-status={debug.status}>
        <Show when={toolbarVisible('standard')}>
          <StandardToolbar />
        </Show>
        <Show when={toolbarVisible('build')}>
          <BuildToolbar />
        </Show>
        <Show when={toolbarVisible('debug')}>
          <DebugToolbar />
        </Show>
      </div>
    </Show>
  );
}
