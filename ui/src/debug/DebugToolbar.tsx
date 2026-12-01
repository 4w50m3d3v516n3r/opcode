/** The debug toolbar: a row under the title bar with everything to run and
 * debug the program: run profile, program arguments, start / continue,
 * pause, stop, restart, stepping, run to cursor and the debug windows. */
import { createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { Icon, type IconName } from '../ui/Icon.tsx';
import { keyFor } from '../workbench/keys.ts';
import { profileArgs, programArgsText, setProgramArgsText } from './programArgs.ts';
import { debug, isActive, profileLabel, setInstructionStepping } from './session.ts';

function tip(label: string, cmd?: string): string {
  const k = cmd ? keyFor(cmd) : undefined;
  return k ? `${label} (${formatKey(k)})` : label;
}

function Btn(props: {
  cmd: string;
  label: string;
  icon: IconName;
  disabled?: boolean;
  id: string;
  text?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      class="dbg-tb-btn"
      classList={{ 'with-text': !!props.text }}
      title={tip(props.label, props.cmd)}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => run(props.cmd)}
      data-action={props.id}
    >
      <Icon name={props.icon} size={15} />
      <Show when={props.text}>
        <span>{props.text}</span>
      </Show>
    </button>
  );
}

interface MenuItem {
  label: string;
  cmd: string;
  args?: unknown;
}

/** A small drop-down of commands. */
function Menu(props: { label: string; icon: IconName; text?: string; id: string; items: MenuItem[] }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  const away = (e: MouseEvent) => {
    if (root && !root.contains(e.target as Node)) setOpen(false);
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') setOpen(false);
  };
  onMount(() => {
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
  });
  onCleanup(() => {
    document.removeEventListener('mousedown', away);
    document.removeEventListener('keydown', esc);
  });
  return (
    <div class="dbg-menu" ref={root}>
      <button
        type="button"
        class="dbg-tb-btn"
        classList={{ 'with-text': !!props.text, on: open() }}
        title={props.label}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={() => setOpen(!open())}
        data-action={props.id}
      >
        <Icon name={props.icon} size={15} />
        <Show when={props.text}>
          <span>{props.text}</span>
        </Show>
        <Icon name="chevronDown" size={11} />
      </button>
      <Show when={open()}>
        <div class="dbg-menu-list" role="menu" aria-label={props.label}>
          <For each={props.items}>
            {(it) => (
              <button
                type="button"
                role="menuitem"
                class="dbg-menu-item"
                data-command={it.cmd}
                onClick={() => {
                  setOpen(false);
                  void run(it.cmd, it.args);
                }}
              >
                <span>{it.label}</span>
                <kbd>{keyFor(it.cmd) ? formatKey(keyFor(it.cmd) as string) : ''}</kbd>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

const START_ITEMS: MenuItem[] = [
  { label: 'Start Debugging', cmd: 'debug.start' },
  { label: 'Start and Stop at main', cmd: 'debug.startAtMain' },
  { label: 'Run Without Debugging', cmd: 'build.run' },
  { label: 'Attach to Process…', cmd: 'debug.attach' },
];

const WINDOW_ITEMS: MenuItem[] = [
  { label: 'Call Stack', cmd: 'debug.showCallStack' },
  { label: 'Variables', cmd: 'debug.showVariables' },
  { label: 'Watch', cmd: 'debug.showWatch' },
  { label: 'Breakpoints', cmd: 'debug.showBreakpoints' },
  { label: 'Registers', cmd: 'debug.showRegisters' },
  { label: 'Disassembly', cmd: 'debug.showDisassembly' },
  { label: 'Memory', cmd: 'debug.showMemory' },
  { label: 'Raw Stack', cmd: 'debug.showRawStack' },
  { label: 'Modules', cmd: 'debug.showModules' },
  { label: 'Debug Console', cmd: 'debug.showConsole' },
];

function statusText(): string {
  switch (debug.status) {
    case 'starting':
      return 'Starting…';
    case 'running':
      return 'Running';
    case 'stopped':
      return `Paused${debug.stopReason ? ` (${debug.stopReason})` : ''}`;
    default:
      return 'Not debugging';
  }
}

export function DebugToolbar(): JSX.Element {
  const stopped = () => debug.status === 'stopped';
  const running = () => debug.status === 'running';
  const argsHint = () => {
    const a = profileArgs();
    return a.length ? a.join(' ') : 'Program arguments';
  };
  return (
    <div
      class="dbg-toolbar"
      role="toolbar"
      aria-label="Run and debug"
      data-debug-toolbar={debug.status}
      data-debug-status={debug.status}
    >
      <button
        type="button"
        class="dbg-profile"
        title="Run profile: what Start and Run launch"
        onClick={() => run('build.selectRunProfile')}
        data-action="run-profile"
      >
        <Icon name="play" size={12} />
        <span class="dbg-profile-name">{profileLabel()}</span>
        <Icon name="chevronDown" size={11} />
      </button>
      <input
        class="input dbg-args"
        type="text"
        spellcheck={false}
        value={programArgsText()}
        placeholder={argsHint()}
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
      <span class="dbg-tb-sep" />
      <Show
        when={isActive()}
        fallback={<Btn cmd="debug.start" label="Start Debugging" icon="play" id="start" text="Start" />}
      >
        <Btn cmd="debug.continue" label="Continue" icon="play" disabled={!stopped()} id="continue" text="Continue" />
      </Show>
      <Menu label="More ways to start" icon="debug" id="start-menu" items={START_ITEMS} />
      <Btn cmd="build.run" label="Run Without Debugging" icon="runNoDebug" disabled={isActive()} id="run" />
      <span class="dbg-tb-sep" />
      <Btn cmd="debug.pause" label="Pause" icon="pause" disabled={!running()} id="pause" />
      <Btn cmd="debug.stop" label="Stop Debugging" icon="stop" disabled={!isActive()} id="stop" />
      <Btn cmd="debug.restart" label="Restart" icon="restart" disabled={!isActive()} id="restart" />
      <span class="dbg-tb-sep" />
      <Btn cmd="debug.stepOver" label="Step Over" icon="stepOver" disabled={!stopped()} id="step-over" />
      <Btn cmd="debug.stepInto" label="Step Into" icon="stepInto" disabled={!stopped()} id="step-into" />
      <Btn cmd="debug.stepOut" label="Step Out" icon="stepOut" disabled={!stopped()} id="step-out" />
      <Btn cmd="debug.runToCursor" label="Run to Cursor" icon="runCursor" disabled={!stopped()} id="run-to-cursor" />
      <button
        type="button"
        class="dbg-tb-btn dbg-tb-toggle"
        classList={{ on: debug.instructionStepping }}
        title={tip('Step by instruction instead of by source line', 'debug.toggleInstructionStepping')}
        aria-label="asm: step by instruction"
        aria-pressed={debug.instructionStepping}
        onClick={() => setInstructionStepping(!debug.instructionStepping)}
        data-action="toggle-instruction"
      >
        <span class="dbg-tb-mono">asm</span>
      </button>
      <span class="dbg-tb-sep" />
      <Menu label="Debug windows" icon="windows" text="Windows" id="windows" items={WINDOW_ITEMS} />
      <span class="dbg-tb-spacer" />
      <span class="dbg-tb-status" data-state={debug.status} title={debug.stopDescription ?? undefined}>
        <span class={`dot ${stopped() ? 'missing' : isActive() ? 'ok' : 'pending'}`} />
        {statusText()}
      </span>
    </div>
  );
}
