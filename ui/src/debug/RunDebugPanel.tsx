import { createEffect, createResource, createSignal, For, type JSX, on, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { run } from '../core/commands.ts';
import { Icon } from '../ui/Icon.tsx';
import { showInputBox } from '../workbench/palette.ts';
import { basename, openFile, relativePath } from '../workspace/workspace.ts';
import { debugApi, type FrameInfo, type Scope, type Variable } from './api.ts';
import {
  addFunctionBreakpoint,
  breakpoints,
  removeAllBreakpoints,
  removeFunctionBreakpoint,
  setExceptionFilter,
  setWatchpoints,
  toggleBreakpoint,
  updateBreakpoint,
} from './breakpoints.ts';
import {
  currentFrame,
  debug,
  evaluate,
  isActive,
  isStopped,
  profileLabel,
  selectFrame,
  selectThread,
  stopTick,
} from './session.ts';

function Section(props: {
  title: string;
  id: string;
  children: JSX.Element;
  actions?: JSX.Element;
  open?: boolean;
}): JSX.Element {
  const [open, setOpen] = createSignal(props.open ?? true);
  return (
    <section class="dbg-section" data-section={props.id}>
      <div class="dbg-section-head">
        <button type="button" class="dbg-section-toggle" onClick={() => setOpen(!open())} aria-expanded={open()}>
          <span class="bl-chevron" classList={{ collapsed: !open() }}>
            <Icon name="chevronDown" size={12} />
          </span>
          {props.title}
        </button>
        <span class="bl-spacer" />
        {props.actions}
      </div>
      <Show when={open()}>
        <div class="dbg-section-body">{props.children}</div>
      </Show>
    </section>
  );
}

function VariableRow(props: { v: Variable; depth: number }): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [children] = createResource(
    () => (open() && props.v.variablesReference ? [props.v.variablesReference, stopTick()] : null),
    async ([ref]) =>
      (await debugApi.request<{ variables: Variable[] }>('variables', { variablesReference: ref })).variables,
  );
  const expandable = () => props.v.variablesReference > 0;
  return (
    <>
      <div class="dbg-var" style={{ 'padding-left': `${8 + props.depth * 14}px` }} data-var={props.v.name}>
        <button
          type="button"
          class="dbg-twisty"
          disabled={!expandable()}
          onClick={() => setOpen(!open())}
          aria-expanded={open()}
        >
          <Show when={expandable()}>
            <span class="bl-chevron" classList={{ collapsed: !open() }}>
              <Icon name="chevronDown" size={11} />
            </span>
          </Show>
        </button>
        <span class="dbg-var-name">{props.v.name}</span>
        <span class="dbg-var-value" title={props.v.type ?? ''}>
          {props.v.value}
        </span>
      </div>
      <Show when={open()}>
        <For each={children() ?? []}>{(c) => <VariableRow v={c} depth={props.depth + 1} />}</For>
      </Show>
    </>
  );
}

function Variables(): JSX.Element {
  const [scopes] = createResource(
    () => (isStopped() && currentFrame() ? [currentFrame()!.id, stopTick()] : null),
    async ([frameId]) => (await debugApi.request<{ scopes: Scope[] }>('scopes', { frameId })).scopes ?? [],
  );
  return (
    <Show when={isStopped()} fallback={<p class="dbg-empty">Variables appear when the program stops.</p>}>
      <For each={scopes() ?? []}>
        {(s) => <VariableRow v={{ name: s.name, value: '', variablesReference: s.variablesReference }} depth={0} />}
      </For>
    </Show>
  );
}

const WATCH_KEY = 'opcode.debug.watch';
function loadWatch(): string[] {
  try {
    return JSON.parse(localStorage.getItem(WATCH_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

function Watch(): JSX.Element {
  const [list, setList] = createSignal<string[]>(loadWatch());
  const [values, setValues] = createStore<Record<string, string>>({});
  const persist = (l: string[]) => {
    setList(l);
    try {
      localStorage.setItem(WATCH_KEY, JSON.stringify(l));
    } catch {}
  };
  createEffect(
    on([stopTick, list], async () => {
      if (!isStopped()) return;
      for (const e of list()) {
        try {
          setValues(e, (await evaluate(e, 'watch')).result);
        } catch (err) {
          setValues(e, String(err).replace(/^evaluate: /, ''));
        }
      }
    }),
  );
  const add = async () => {
    const e = await showInputBox({ prompt: 'Expression to watch (e.g. values[0], $rax, *(int*)$rsp)' });
    if (e?.trim()) persist([...list(), e.trim()]);
  };
  return (
    <>
      <For each={list()}>
        {(e) => (
          <div class="dbg-var" data-watch={e}>
            <span class="dbg-var-name">{e}</span>
            <span class="dbg-var-value">{isStopped() ? (values[e] ?? '…') : ''}</span>
            <button
              type="button"
              class="icon-btn"
              title="Remove"
              aria-label={`Remove ${e}`}
              onClick={() => persist(list().filter((x) => x !== e))}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
      </For>
      <button type="button" class="btn-link dbg-add" onClick={() => void add()}>
        + Add expression
      </button>
    </>
  );
}

async function lockThreads(on: boolean): Promise<void> {
  try {
    await debugApi.request('opcode/schedulerLocking', { on });
  } catch (e) {
    const { notify } = await import('../core/notifications.ts');
    notify({ message: 'Could not change thread scheduling', detail: String(e), severity: 'error' });
  }
}

function CallStack(): JSX.Element {
  const [info] = createResource(
    () => (isStopped() ? stopTick() : null),
    async () => (await debugApi.request<{ frames: FrameInfo[] }>('opcode/frames')).frames,
  );
  const unwind = (i: number) => info()?.[i]?.unwindInfo;
  return (
    <Show when={debug.frames.length} fallback={<p class="dbg-empty">{isActive() ? 'Running…' : 'Not debugging.'}</p>}>
      <Show when={debug.threads.length > 1}>
        <div class="dbg-threads">
          <select
            class="select"
            value={String(debug.threadId ?? '')}
            onChange={(e) => void selectThread(Number(e.currentTarget.value))}
            aria-label="Thread"
          >
            <For each={debug.threads}>{(t) => <option value={t.id}>{`#${t.id} ${t.name}`}</option>}</For>
          </select>
          <label class="check small" title="Other threads stay frozen while you step (GDB scheduler-locking)">
            <input type="checkbox" onChange={(e) => void lockThreads(e.currentTarget.checked)} />
            Freeze other threads
          </label>
        </div>
      </Show>
      <For each={debug.frames}>
        {(f, i) => (
          <button
            type="button"
            class="dbg-frame"
            classList={{ selected: i() === debug.frameIndex }}
            data-frame={f.name}
            onClick={() => selectFrame(i())}
          >
            <span class="dbg-frame-name">{f.name}</span>
            <Show when={unwind(i()) === false}>
              <span
                class="dbg-unwind-warn"
                title="No SEH unwind data (.pdata) for this function: frames above it may be wrong unless it is a leaf function."
                data-unwind-warning
              >
                <Icon name="warning" size={12} />
              </span>
            </Show>
            <span class="dbg-frame-loc">
              {f.source?.path ? `${basename(f.source.path)}:${f.line}` : (f.instructionPointerReference ?? '')}
            </span>
          </button>
        )}
      </For>
    </Show>
  );
}

function Breakpoints(): JSX.Element {
  const editCondition = async (path: string, line: number) => {
    const { showQuickPick } = await import('../workbench/palette.ts');
    const b = breakpoints.files[
      Object.keys(breakpoints.files).find((k) => breakpoints.files[k]!.path === path) ?? ''
    ]?.items.find((x) => x.line === line);
    const kind = await showQuickPick(
      [
        {
          id: 'condition',
          value: 'condition',
          label: 'Condition',
          description: b?.condition ?? 'Stop only when an expression is true (e.g. i == 7)',
        },
        {
          id: 'hitCondition',
          value: 'hitCondition',
          label: 'Hit count',
          description: b?.hitCondition ?? 'Stop on the n-th hit (e.g. 5)',
        },
        {
          id: 'logMessage',
          value: 'logMessage',
          label: 'Log message (logpoint)',
          description: b?.logMessage ?? 'Print instead of stopping; {expr} is evaluated',
        },
      ],
      { placeholder: `Breakpoint options for line ${line}` },
    );
    if (!kind) return;
    const key = kind.value as 'condition' | 'hitCondition' | 'logMessage';
    const v = await showInputBox({ prompt: `${kind.label} (empty to remove)`, value: b?.[key] ?? '' });
    if (v !== undefined) updateBreakpoint(path, line, { [key]: v });
  };
  const addWatchpoint = async () => {
    const e = await showInputBox({
      prompt: 'Data breakpoint: stop when this changes (e.g. counter, *(long*)0x5ffd60)',
    });
    if (!e?.trim()) return;
    try {
      const r = await debugApi.request<{ id: number }>('opcode/watch', { expression: e.trim(), access: 'write' });
      setWatchpoints([...breakpoints.watchpoints, { expression: e.trim(), access: 'write', id: r.id }]);
    } catch (err) {
      const { notify } = await import('../core/notifications.ts');
      notify({ message: 'Data breakpoint failed', detail: String(err), severity: 'error' });
    }
  };
  return (
    <>
      <label class="check dbg-check">
        <input
          type="checkbox"
          checked={breakpoints.exceptions.throw}
          onChange={(e) => setExceptionFilter('throw', e.currentTarget.checked)}
        />
        C++ exceptions: when thrown
      </label>
      <label class="check dbg-check">
        <input
          type="checkbox"
          checked={breakpoints.exceptions.catch}
          onChange={(e) => setExceptionFilter('catch', e.currentTarget.checked)}
        />
        C++ exceptions: when caught
      </label>
      <For each={Object.values(breakpoints.files)}>
        {(f) => (
          <For each={f.items}>
            {(b) => (
              <div class="dbg-bp-row" data-bp={`${basename(f.path)}:${b.line}`}>
                <input
                  type="checkbox"
                  checked={b.enabled}
                  onChange={(e) => updateBreakpoint(f.path, b.line, { enabled: e.currentTarget.checked })}
                  aria-label="Enabled"
                />
                <span
                  class={`dbg-glyph-inline ${b.verified === false ? 'dbg-bp-unverified' : b.condition ? 'dbg-bp-conditional' : 'dbg-bp'}`}
                />
                <button
                  type="button"
                  class="btn-link dbg-bp-loc"
                  onClick={() => void openFile(f.path, { line: b.line })}
                  title={relativePath(f.path)}
                >
                  {basename(f.path)}:{b.line}
                </button>
                <span class="muted small dbg-bp-detail">{b.message ?? b.condition ?? b.logMessage ?? ''}</span>
                <button
                  type="button"
                  class="icon-btn"
                  title="Condition"
                  aria-label="Edit condition"
                  onClick={() => void editCondition(f.path, b.line)}
                >
                  <Icon name="settings" size={11} />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  title="Remove"
                  aria-label="Remove breakpoint"
                  onClick={() => toggleBreakpoint(f.path, b.line)}
                >
                  <Icon name="close" size={11} />
                </button>
              </div>
            )}
          </For>
        )}
      </For>
      <For each={breakpoints.functions}>
        {(fb) => (
          <div class="dbg-bp-row">
            <span class="dbg-glyph-inline dbg-bp" />
            <span class="mono">ƒ {fb.name}</span>
            <span class="bl-spacer" />
            <button
              type="button"
              class="icon-btn"
              aria-label="Remove function breakpoint"
              onClick={() => removeFunctionBreakpoint(fb.name)}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
      </For>
      <For each={breakpoints.watchpoints}>
        {(w) => (
          <div class="dbg-bp-row">
            <span class="dbg-glyph-inline dbg-bp-log" />
            <span class="mono">⌖ {w.expression}</span>
          </div>
        )}
      </For>
      <div class="row-gap dbg-add">
        <button
          type="button"
          class="btn-link"
          onClick={async () => {
            const n = await showInputBox({ prompt: 'Function or label (e.g. map_sum_nasm)' });
            if (n?.trim()) addFunctionBreakpoint(n.trim());
          }}
        >
          + Function
        </button>
        <Show when={isStopped()}>
          <button type="button" class="btn-link" onClick={() => void addWatchpoint()}>
            + Data breakpoint
          </button>
        </Show>
        <span class="bl-spacer" />
        <button type="button" class="btn-link" onClick={removeAllBreakpoints}>
          Remove all
        </button>
      </div>
    </>
  );
}

const SYMBOLS: Record<string, [string, string]> = {
  debug: ['debug info', 'Full debug information: source lines, variables'],
  exports: ['exports', 'Only exported symbols: no source lines or variables'],
  none: ['no symbols', 'No symbols were read'],
};

function Modules(): JSX.Element {
  const [status] = createResource(
    () => (isStopped() ? stopTick() : null),
    async () => {
      const r = await debugApi.request<{ modules: { path: string; symbols: string }[] }>('opcode/modules');
      return new Map(r.modules.map((m) => [m.path.toLowerCase(), m.symbols]));
    },
  );
  const symbols = (path: string) => status()?.get(path.toLowerCase());
  return (
    <Show when={debug.modules.length} fallback={<p class="dbg-empty">Loaded modules appear while debugging.</p>}>
      <For each={debug.modules}>
        {(m) => (
          <div class="dbg-module" title={m.path ?? m.name}>
            <span class="mono">{basename(m.path ?? m.name)}</span>
            <span class="bl-spacer" />
            <Show when={symbols(m.path ?? m.name)}>
              {(s) => (
                <span class={`pill dbg-syms dbg-syms-${s()}`} title={SYMBOLS[s()]?.[1]} data-symbols={s()}>
                  {SYMBOLS[s()]?.[0] ?? s()}
                </span>
              )}
            </Show>
            <button
              type="button"
              class="btn-link small"
              onClick={async () => (await import('../build/PeInfoView.tsx')).showPeInfo(m.path ?? m.name)}
            >
              Sections
            </button>
          </div>
        )}
      </For>
    </Show>
  );
}

export function RunDebugPanel(): JSX.Element {
  return (
    <div class="dbg-panel panel-scroll" data-debug-status={debug.status}>
      <div class="dbg-start">
        <Show
          when={isActive()}
          fallback={
            <button type="button" class="btn-primary" onClick={() => run('debug.start')} data-action="debug-start">
              <Icon name="play" size={13} /> Start Debugging
            </button>
          }
        >
          <span class="dbg-status">
            <span class={`dot ${debug.status === 'stopped' ? 'missing' : 'ok'}`} />
            {debug.status === 'stopped'
              ? `Paused${debug.stopReason ? ` (${debug.stopReason})` : ''}`
              : debug.status === 'starting'
                ? 'Starting…'
                : 'Running'}
          </span>
        </Show>
        <span class="muted small" title="Run profile">
          {profileLabel()}
        </span>
      </div>
      <Show when={debug.stopReason === 'exception' || debug.stopDescription}>
        <p class="probe-hint dbg-stop-note">{debug.stopDescription ?? 'Stopped on an exception.'}</p>
      </Show>
      <Section title="Call Stack" id="callstack">
        <CallStack />
      </Section>
      <Section title="Variables" id="variables">
        <Variables />
      </Section>
      <Section title="Watch" id="watch">
        <Watch />
      </Section>
      <Section title="Breakpoints" id="breakpoints">
        <Breakpoints />
      </Section>
      <Section title="Modules" id="modules" open={false}>
        <Modules />
      </Section>
    </div>
  );
}
