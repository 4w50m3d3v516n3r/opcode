import { createEffect, createSignal, For, Index, type JSX, on, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { mark, tr } from '../i18n/i18n.ts';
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
  currentStop,
  debug,
  evaluate,
  isActive,
  isStopped,
  selectFrame,
  selectThread,
  stopTick,
} from './session.ts';
import { createStopData } from './stopData.ts';

/** What the user opened and closed, by path (`Locals/point/x`): it stays that
 *  way from stop to stop. */
const [expanded, setExpanded] = createStore<Record<string, boolean>>({});
/** Open from the start. Registers have a window of their own. */
const OPEN_SCOPES = new Set([mark('Arguments'), mark('Locals')]);

function VariableRow(props: { v: Variable; path: string; depth: number }): JSX.Element {
  const open = () => expanded[props.path] ?? (props.depth === 0 && OPEN_SCOPES.has(props.path));
  const children = createStopData(
    // An object, not the number: GDB counts from the start again at each
    // stop, and the same number then means another variable.
    () => (open() && props.v.variablesReference ? { ref: props.v.variablesReference } : null),
    async ({ ref }) =>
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
          onClick={() => setExpanded(props.path, !open())}
          aria-expanded={open()}
        >
          <Show when={expandable()}>
            <span class="bl-chevron" classList={{ collapsed: !open() }}>
              <Icon name="chevronDown" size={11} />
            </span>
          </Show>
        </button>
        <span class="dbg-var-name">{props.depth ? props.v.name : tr(props.v.name)}</span>
        <span class="dbg-var-value" title={props.v.type ?? ''}>
          {props.v.value}
        </span>
      </div>
      <Show when={open()}>
        {/* By position: a step changes the values in place, the rows stay. */}
        <Index each={children() ?? []}>
          {(c) => <VariableRow v={c()} path={`${props.path}/${c().name}`} depth={props.depth + 1} />}
        </Index>
      </Show>
    </>
  );
}

function Variables(): JSX.Element {
  const scopes = createStopData(
    () => (currentStop() !== null && currentFrame() ? { frameId: currentFrame()!.id } : null),
    async ({ frameId }) => (await debugApi.request<{ scopes: Scope[] }>('scopes', { frameId })).scopes ?? [],
  );
  return (
    // While the program runs, the values of the last stop stay, dimmed: a step
    // must not empty the window and scroll it back to the top.
    <Show
      when={debug.frames.length}
      fallback={<p class="dbg-empty">{tr('Variables appear when the program stops.')}</p>}
    >
      <div class="dbg-vars" classList={{ running: !isStopped() }}>
        <Index each={scopes() ?? []}>
          {(s) => (
            <VariableRow
              v={{ name: s().name, value: '', variablesReference: s().variablesReference }}
              path={s().name}
              depth={0}
            />
          )}
        </Index>
      </div>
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
      if (currentStop() === null) return;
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
    const e = await showInputBox({ prompt: tr('Expression to watch (e.g. values[0], $rax, *(int*)$rsp)') });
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
              title={tr('Remove')}
              aria-label={tr('Remove {0}', e)}
              onClick={() => persist(list().filter((x) => x !== e))}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        )}
      </For>
      <button type="button" class="btn-link dbg-add" onClick={() => void add()}>
        {tr('+ Add expression')}
      </button>
    </>
  );
}

async function lockThreads(on: boolean): Promise<void> {
  try {
    await debugApi.request('opcode/schedulerLocking', { on });
  } catch (e) {
    const { notify } = await import('../core/notifications.ts');
    notify({ message: tr('Could not change thread scheduling'), detail: String(e), severity: 'error' });
  }
}

function CallStack(): JSX.Element {
  const info = createStopData(
    currentStop,
    async () => (await debugApi.request<{ frames: FrameInfo[] }>('opcode/frames')).frames,
  );
  const unwind = (i: number) => info()?.[i]?.unwindInfo;
  return (
    <Show
      when={debug.frames.length}
      fallback={<p class="dbg-empty">{isActive() ? tr('Running…') : tr('Not debugging.')}</p>}
    >
      <Show when={debug.threads.length > 1}>
        <div class="dbg-threads">
          <select
            class="select"
            value={String(debug.threadId ?? '')}
            onChange={(e) => void selectThread(Number(e.currentTarget.value))}
            aria-label={tr('Thread')}
          >
            <For each={debug.threads}>{(t) => <option value={t.id}>{`#${t.id} ${t.name}`}</option>}</For>
          </select>
          <label class="check small" title={tr('Other threads stay frozen while you step (GDB scheduler-locking)')}>
            <input type="checkbox" onChange={(e) => void lockThreads(e.currentTarget.checked)} />
            {tr('Freeze other threads')}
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
                title={tr(
                  'No SEH unwind data (.pdata) for this function: frames above it may be wrong unless it is a leaf function.',
                )}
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
          label: tr('Condition'),
          description: b?.condition ?? tr('Stop only when an expression is true (e.g. i == 7)'),
        },
        {
          id: 'hitCondition',
          value: 'hitCondition',
          label: tr('Hit count'),
          description: b?.hitCondition ?? tr('Stop on the n-th hit (e.g. 5)'),
        },
        {
          id: 'logMessage',
          value: 'logMessage',
          label: tr('Log message (logpoint)'),
          description: b?.logMessage ?? tr('Print instead of stopping; {expr} is evaluated'),
        },
      ],
      { placeholder: tr('Breakpoint options for line {0}', line) },
    );
    if (!kind) return;
    const key = kind.value as 'condition' | 'hitCondition' | 'logMessage';
    const v = await showInputBox({ prompt: tr('{0} (empty to remove)', kind.label), value: b?.[key] ?? '' });
    if (v !== undefined) updateBreakpoint(path, line, { [key]: v });
  };
  const addWatchpoint = async () => {
    const e = await showInputBox({
      prompt: tr('Data breakpoint: stop when this changes (e.g. counter, *(long*)0x5ffd60)'),
    });
    if (!e?.trim()) return;
    try {
      const r = await debugApi.request<{ id: number }>('opcode/watch', { expression: e.trim(), access: 'write' });
      setWatchpoints([...breakpoints.watchpoints, { expression: e.trim(), access: 'write', id: r.id }]);
    } catch (err) {
      const { notify } = await import('../core/notifications.ts');
      notify({ message: tr('Data breakpoint failed'), detail: String(err), severity: 'error' });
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
        {tr('C++ exceptions: when thrown')}
      </label>
      <label class="check dbg-check">
        <input
          type="checkbox"
          checked={breakpoints.exceptions.catch}
          onChange={(e) => setExceptionFilter('catch', e.currentTarget.checked)}
        />
        {tr('C++ exceptions: when caught')}
      </label>
      <For each={Object.values(breakpoints.files)}>
        {(f) => (
          <For each={f.items}>
            {(b) => (
              <div
                class="dbg-bp-row"
                data-bp={`${basename(f.path)}:${b.line}`}
                data-verified={b.verified === undefined ? undefined : String(b.verified)}
              >
                <input
                  type="checkbox"
                  checked={b.enabled}
                  onChange={(e) => updateBreakpoint(f.path, b.line, { enabled: e.currentTarget.checked })}
                  aria-label={tr('Enabled')}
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
                  title={tr('Condition')}
                  aria-label={tr('Edit condition')}
                  onClick={() => void editCondition(f.path, b.line)}
                >
                  <Icon name="settings" size={11} />
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  title={tr('Remove')}
                  aria-label={tr('Remove breakpoint')}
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
              aria-label={tr('Remove function breakpoint')}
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
            const n = await showInputBox({ prompt: tr('Function or label (e.g. map_sum_nasm)') });
            if (n?.trim()) addFunctionBreakpoint(n.trim());
          }}
        >
          {tr('+ Function')}
        </button>
        <Show when={isStopped()}>
          <button type="button" class="btn-link" onClick={() => void addWatchpoint()}>
            {tr('+ Data breakpoint')}
          </button>
        </Show>
        <span class="bl-spacer" />
        <button type="button" class="btn-link" onClick={removeAllBreakpoints}>
          {tr('Remove all')}
        </button>
      </div>
    </>
  );
}

const SYMBOLS: Record<string, [string, string]> = {
  debug: [mark('debug info'), mark('Full debug information: source lines, variables')],
  exports: [mark('exports'), mark('Only exported symbols: no source lines or variables')],
  none: [mark('no symbols'), mark('No symbols were read')],
};

function Modules(): JSX.Element {
  const status = createStopData(currentStop, async () => {
    const r = await debugApi.request<{ modules: { path: string; symbols: string }[] }>('opcode/modules');
    return new Map(r.modules.map((m) => [m.path.toLowerCase(), m.symbols]));
  });
  const symbols = (path: string) => status()?.get(path.toLowerCase());
  return (
    <Show
      when={debug.modules.length}
      fallback={<p class="dbg-empty">{tr('Loaded modules appear while debugging.')}</p>}
    >
      <For each={debug.modules}>
        {(m) => (
          <div class="dbg-module" title={m.path ?? m.name}>
            <span class="mono">{basename(m.path ?? m.name)}</span>
            <span class="bl-spacer" />
            <Show when={symbols(m.path ?? m.name)}>
              {(s) => (
                <span class={`pill dbg-syms dbg-syms-${s()}`} title={tr(SYMBOLS[s()]?.[1] ?? '')} data-symbols={s()}>
                  {tr(SYMBOLS[s()]?.[0] ?? s())}
                </span>
              )}
            </Show>
            <button
              type="button"
              class="btn-link small"
              onClick={async () => (await import('../build/PeInfoView.tsx')).showPeInfo(m.path ?? m.name)}
            >
              {tr('Sections')}
            </button>
          </div>
        )}
      </For>
    </Show>
  );
}

function View(props: { id: string; children: JSX.Element }): JSX.Element {
  return (
    <div class="dbg-view panel-scroll" data-view={props.id}>
      {props.children}
    </div>
  );
}

export function CallStackPanel(): JSX.Element {
  return (
    <View id="callstack">
      <Show when={debug.stopReason === 'exception' || debug.stopDescription}>
        <p class="probe-hint dbg-stop-note">{debug.stopDescription ?? tr('Stopped on an exception.')}</p>
      </Show>
      <CallStack />
    </View>
  );
}

export function VariablesPanel(): JSX.Element {
  return (
    <View id="variables">
      <Variables />
    </View>
  );
}

export function WatchPanel(): JSX.Element {
  return (
    <View id="watch">
      <Watch />
    </View>
  );
}

export function BreakpointsPanel(): JSX.Element {
  return (
    <View id="breakpoints">
      <Breakpoints />
    </View>
  );
}

export function ModulesPanel(): JSX.Element {
  return (
    <View id="modules">
      <Modules />
    </View>
  );
}
