/** The debug toolbar (title bar, while a session runs). */
import { type JSX, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { keyFor } from '../workbench/keys.ts';
import { debug, isActive, setInstructionStepping } from './session.ts';

function Btn(props: { cmd: string; label: string; glyph: string; disabled?: boolean; id?: string }): JSX.Element {
  const key = () => {
    const k = keyFor(props.cmd);
    return k ? ` (${formatKey(k)})` : '';
  };
  return (
    <button
      type="button"
      class="dbg-tb-btn"
      title={`${props.label}${key()}`}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => run(props.cmd)}
      data-action={props.id}
    >
      {props.glyph}
    </button>
  );
}

export function DebugToolbar(): JSX.Element {
  const stopped = () => debug.status === 'stopped';
  return (
    <Show when={isActive()}>
      <div class="dbg-toolbar" role="toolbar" aria-label="Debug" data-debug-toolbar={debug.status}>
        <Show
          when={stopped()}
          fallback={<Btn cmd="debug.pause" label="Pause" glyph="⏸" disabled={debug.status !== 'running'} id="pause" />}
        >
          <Btn cmd="debug.continue" label="Continue" glyph="▶" id="continue" />
        </Show>
        <Btn cmd="debug.stepOver" label="Step Over" glyph="↷" disabled={!stopped()} id="step-over" />
        <Btn cmd="debug.stepInto" label="Step Into" glyph="↓" disabled={!stopped()} id="step-into" />
        <Btn cmd="debug.stepOut" label="Step Out" glyph="↑" disabled={!stopped()} id="step-out" />
        <button
          type="button"
          class="dbg-tb-btn dbg-tb-toggle"
          classList={{ on: debug.instructionStepping }}
          title="Step by instruction (instead of by line)"
          aria-pressed={debug.instructionStepping}
          onClick={() => setInstructionStepping(!debug.instructionStepping)}
          data-action="toggle-instruction"
        >
          i
        </button>
        <Btn cmd="debug.restart" label="Restart" glyph="↻" id="restart" />
        <Btn cmd="debug.stop" label="Stop" glyph="■" id="stop" />
      </div>
    </Show>
  );
}
