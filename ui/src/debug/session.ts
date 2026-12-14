/** Debug session controller: lifecycle, stops, threads and frames, stepping
 * (line or instruction), run to cursor, set next statement, console. */

import { batch, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { buildApi } from '../build/api.ts';
import { build, currentProfile, runBuild, startBefore } from '../build/build.ts';
import { ipc } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { keyOf } from '../editor/documents.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { basename, openFile } from '../workspace/workspace.ts';
import { type DapBreakpoint, type DebugEvent, debugApi, type SourceBreakpoint, type StackFrame } from './api.ts';
import {
  applyVerification,
  breakpoints,
  clearVerification,
  enabledSourceBreakpoints,
  exceptionFilters,
  onBreakpointsChanged,
} from './breakpoints.ts';
import { type ConsoleLine, ConsoleText } from './consoleText.ts';
import { programArgsOverride, quoteArg } from './programArgs.ts';
import { isNotStopped } from './stopData.ts';

export type Status = 'idle' | 'starting' | 'running' | 'stopped' | 'terminated';

interface State {
  status: Status;
  session: number | null;
  title: string;
  threads: { id: number; name: string }[];
  threadId: number | null;
  frames: StackFrame[];
  /** `frames` are those of the current stop, not still of the one before. */
  framesReady: boolean;
  frameIndex: number;
  stopReason: string | null;
  stopDescription: string | null;
  console: ConsoleLine[];
  modules: { id: string; name: string; path?: string }[];
  /** Step by instruction instead of by line. */
  instructionStepping: boolean;
  arch: string;
}

const [state, setState] = createStore<State>({
  status: 'idle',
  session: null,
  title: '',
  threads: [],
  threadId: null,
  frames: [],
  framesReady: false,
  frameIndex: 0,
  stopReason: null,
  stopDescription: null,
  console: [],
  modules: [],
  instructionStepping: false,
  arch: 'x64',
});
export const debug = state;

/** Increments on every stop (and frame selection): views refresh on it. */
const [stopTick, setStopTick] = createSignal(0);

export { stopTick };

export function currentFrame(): StackFrame | undefined {
  return state.frames[state.frameIndex];
}

export const isStopped = () => state.status === 'stopped';
/**
 * What the views load their data for: a new number for each stop (and each
 * selected frame), once its call stack is known; null while there is none.
 * Frame ids are only valid for one stop, so nothing may ask GDB before that.
 */
export const currentStop = (): number | null => (isStopped() && state.framesReady ? stopTick() : null);
export const isActive = () => state.status === 'starting' || state.status === 'running' || state.status === 'stopped';

const consoleText = new ConsoleText();
/** Program output not shown yet: shown once per frame, however much it writes. */
let pendingOutput = '';
let outputTimer: ReturnType<typeof setTimeout> | undefined;

function editConsole(edit: (lines: ConsoleLine[]) => void): void {
  setState('console', produce(edit));
}

function flushOutput(): void {
  clearTimeout(outputTimer);
  outputTimer = undefined;
  const text = pendingOutput;
  pendingOutput = '';
  if (text) editConsole((c) => consoleText.program(c, text));
}

function appendOutput(text: string): void {
  pendingOutput += text;
  // Not requestAnimationFrame: it does not run while the window is hidden.
  outputTimer ??= setTimeout(flushOutput, 16);
}

export function clearConsole(): void {
  flushOutput();
  consoleText.reset();
  setState('console', []);
}

export function appendConsole(text: string, category: ConsoleLine['category']): void {
  flushOutput();
  editConsole((c) => consoleText.message(c, text, category));
}

/** Counts stops and starts of the program, to drop answers about an earlier stop. */
let stopSeq = 0;

async function refreshStop(threadId: number): Promise<void> {
  const seq = stopSeq;
  const outdated = () => seq !== stopSeq || state.status !== 'stopped';
  try {
    const [threads, st] = await Promise.all([
      debugApi.request<{ threads: { id: number; name: string }[] }>('threads'),
      debugApi.request<{ stackFrames: StackFrame[] }>('stackTrace', { threadId, levels: 64 }),
    ]);
    if (outdated()) return; // the user went on already
    batch(() => {
      setState({
        threads: threads.threads ?? [],
        threadId,
        frames: st.stackFrames ?? [],
        framesReady: true,
        frameIndex: 0,
      });
      setStopTick((n) => n + 1);
    });
    revealFrame();
  } catch (e) {
    if (outdated()) return;
    // Without a call stack, the registers and memory still say something.
    batch(() => {
      setState({ frames: [], framesReady: true, frameIndex: 0 });
      setStopTick((n) => n + 1);
    });
    log.error(`debug: refreshing the stop failed: ${e}`);
  }
}

/** Sources named in debug info that are not on this machine (e.g. the C
 *  runtime's crtexe.c, built on MSYS2's build server): said once per session. */
const missingSources = new Set<string>();

/** Show the selected frame's source line, or the disassembly when there is
 *  none, or when the source file is not on this machine. */
export function revealFrame(): void {
  const f = currentFrame();
  if (!f) return;
  const path = f.source?.path;
  if (!path || f.line <= 0) {
    layoutActions.reveal('disassembly');
    return;
  }
  void openFile(path, { line: f.line }, { quiet: true }).then((ok) => {
    if (ok) return;
    layoutActions.reveal('disassembly');
    const key = path.toLowerCase();
    if (missingSources.has(key)) return;
    missingSources.add(key);
    appendConsole(
      tr(
        'Source not available: {0} ({1}). It is not on this machine, so the Disassembly shows where the program is.\n',
        path,
        f.name,
      ),
      'info',
    );
  });
}

/** Show another thread's call stack. */
export async function selectThread(threadId: number): Promise<void> {
  if (state.status !== 'stopped') return;
  await refreshStop(threadId);
}

export function selectFrame(index: number): void {
  if (index < 0 || index >= state.frames.length) return;
  batch(() => {
    setState('frameIndex', index);
    setStopTick((n) => n + 1);
  });
  revealFrame();
}

/** Why GDB says it stopped, as the title bar shows it. */
export const STOP_REASONS = [
  mark('breakpoint'),
  mark('data breakpoint'),
  mark('function breakpoint'),
  mark('step'),
  mark('pause'),
  mark('exception'),
  mark('entry'),
  mark('signal'),
];

function onEvent(e: DebugEvent): void {
  if (state.session !== null && e.session !== state.session) return;
  const b = (e.body ?? {}) as Record<string, unknown>;
  switch (e.event) {
    case 'stopped': {
      const reason = String(b.reason ?? 'stopped');
      const threadId = Number(b.threadId ?? state.threadId ?? 1);
      stopSeq++;
      setState({
        status: 'stopped',
        framesReady: false,
        threadId,
        stopReason: reason,
        stopDescription: (b.description as string) ?? null,
      });
      void refreshStop(threadId);
      // An exception shows where it happened; other stops leave the debug
      // layout as the user arranged it.
      if (reason === 'exception') {
        layoutActions.reveal('variables');
        layoutActions.reveal('callstack');
      }
      break;
    }
    case 'continued':
      stopSeq++;
      setState({ status: 'running', stopReason: null });
      break;
    case 'output': {
      const cat = String(b.category ?? 'console');
      // Breakpoints are set before GDB loads the program; it reports them
      // pending and binds them at load. Not worth alarming anyone. Nor is
      // one set in the editor: it shows there.
      const text = String(b.output ?? '');
      // Marked by opcode_gdb.py: GDB's own messages are "stdout" as well.
      if ((b.data as { program?: boolean } | undefined)?.program) {
        appendOutput(text);
        break;
      }
      if (
        /^No source file named .*\.\s*$|^Breakpoint \d+ (\(.*\) pending\.|at 0x[0-9a-f]+: .*)\s*$|^No symbol table is loaded\./.test(
          text,
        )
      )
        break;
      appendConsole(text, cat === 'stdout' ? 'stdout' : cat === 'stderr' ? 'stderr' : 'console');
      break;
    }
    case 'module': {
      const m = b.module as { id: string; name: string; path?: string } | undefined;
      if (!m) break;
      setState('modules', (list) =>
        b.reason === 'removed' ? list.filter((x) => x.id !== m.id) : [...list.filter((x) => x.id !== m.id), m],
      );
      break;
    }
    case 'breakpoint': {
      // Pending breakpoints resolve when modules load: ask again for the file.
      const bp = b.breakpoint as { source?: { path?: string } } | undefined;
      if (bp?.source?.path) void pushFile(bp.source.path);
      break;
    }
    case 'exited':
      appendConsole(tr('\nProgram exited with code {0}.\n', String(b.exitCode ?? '?')), 'info');
      reportUnbound();
      break;
    case 'terminated':
      // The program ended by itself: keep its output and exit code in view.
      finish(b.gdbExited ? tr('The debugger exited.') : null, true);
      break;
  }
}

function finish(message: string | null, showConsole = false): void {
  // Stop Debugging finishes at once; GDB's 'terminated' event follows.
  if (state.status === 'idle' || state.status === 'terminated') return;
  batch(() => {
    setState({ status: 'terminated', frames: [], threads: [], threadId: null, stopReason: null });
    setStopTick((n) => n + 1);
  });
  clearVerification();
  if (message) appendConsole(`${message}\n`, 'info');
  void debugApi.stop().catch(() => {});
  // Back to the design layout, unless Restart starts again right away.
  if (restarting) return;
  layoutActions.setMode('design');
  // Without this the debug windows flash up and vanish with the program's
  // output when it runs to the end, and nothing says what happened.
  if (showConsole) layoutActions.reveal('debug-console');
}

let listening = false;
let restarting = false;
export async function initDebug(): Promise<void> {
  if (listening) return;
  listening = true;
  await debugApi.onEvent(onEvent);
  // Breakpoint edits during a session go to GDB right away.
  onBreakpointsChanged((path) => {
    if (!isActive() || state.status === 'starting') return;
    if (path) void pushFile(path);
    else void pushGlobal();
  });
}

/** Real paths (links and junctions resolved), cached per path. */
const realPaths = new Map<string, Promise<string>>();
function realPath(path: string): Promise<string> {
  const k = keyOf(path);
  let p = realPaths.get(k);
  if (!p) {
    p = ipc.fsResolve(path).catch(() => path);
    realPaths.set(k, p);
  }
  return p;
}

/** The breakpoints of one source file as GDB knows it, and the files they were set in. */
interface GdbSource {
  path: string;
  breakpoints: SourceBreakpoint[];
  /** The files the breakpoints were set in, and how many each has, in order. */
  parts: { path: string; count: number }[];
}

/**
 * The enabled breakpoints grouped by the real path of their file. GDB knows a
 * file by the path in the debug info, which is the real one: a breakpoint set
 * in `F:\src\app\main.c`, where `F:\src` links to `E:\src`, must go to GDB as
 * `E:\src\app\main.c`, or it never binds and the program runs through.
 */
async function gdbSources(only?: string): Promise<GdbSource[]> {
  const groups = new Map<string, GdbSource>();
  for (const f of enabledSourceBreakpoints()) {
    const real = await realPath(f.path);
    const k = keyOf(real);
    if (only !== undefined && k !== keyOf(only)) continue;
    let g = groups.get(k);
    if (!g) {
      g = { path: real, breakpoints: [], parts: [] };
      groups.set(k, g);
    }
    g.parts.push({ path: f.path, count: f.breakpoints.length });
    g.breakpoints.push(...f.breakpoints);
  }
  return [...groups.values()];
}

/** GDB's answer for one source, back on the files the breakpoints were set in. */
function applyResults(source: GdbSource, results: DapBreakpoint[]): void {
  let i = 0;
  for (const p of source.parts) {
    applyVerification(p.path, results.slice(i, i + p.count));
    i += p.count;
  }
}

/** The breakpoints of a file (by any of its paths) to GDB. */
async function pushFile(path: string): Promise<void> {
  const real = await realPath(path);
  const source = (await gdbSources(real))[0] ?? { path: real, breakpoints: [], parts: [] };
  try {
    const r = await debugApi.request<{ breakpoints: DapBreakpoint[] }>('setBreakpoints', {
      source: { path: source.path },
      breakpoints: source.breakpoints,
    });
    applyResults(source, r.breakpoints ?? []);
  } catch (e) {
    log.error(`setBreakpoints ${source.path}: ${e}`);
  }
}

/**
 * When the program has ended: a Debug Console line for each enabled breakpoint
 * GDB never bound, so a run that did not stop says why. (Before the program
 * starts, GDB reports every breakpoint as pending, so this waits for the end.)
 */
function reportUnbound(): void {
  for (const f of Object.values(breakpoints.files))
    for (const b of f.items)
      if (b.enabled && b.verified === false)
        appendConsole(
          `${tr('Breakpoint {0} was never bound, so execution did not stop there.', `${basename(f.path)}:${b.line}`)}${b.message ? ` (${b.message})` : ''}\n`,
          'info',
        );
}

async function pushGlobal(): Promise<void> {
  try {
    await debugApi.request('setFunctionBreakpoints', {
      breakpoints: breakpoints.functions.filter((f) => f.enabled).map((f) => ({ name: f.name })),
    });
    await debugApi.request('setExceptionBreakpoints', { filters: exceptionFilters() });
    await debugApi.request('setInstructionBreakpoints', {
      breakpoints: breakpoints.instructions.filter((b) => b.enabled).map((b) => ({ instructionReference: b.address })),
    });
  } catch (e) {
    log.error(`breakpoints: ${e}`);
  }
}

/** Start debugging the current run profile (building first), or attach to `pid`. */
export async function startDebugging(
  opts: { pid?: number; stopOnEntry?: boolean; build?: boolean } = {},
): Promise<void> {
  if (isActive()) {
    if (state.status === 'stopped') await continueRun();
    return;
  }
  await initDebug();
  if (opts.pid === undefined && opts.build !== false) {
    const s = await runBuild('build');
    if (!s?.ok) return;
  }
  batch(() => {
    clearConsole();
    setState({
      status: 'starting',
      modules: [],
      frames: [],
      threads: [],
      session: null,
      stopReason: null,
    });
  });
  missingSources.clear();
  const args = opts.pid === undefined ? programArgsOverride() : undefined;
  appendConsole(
    `${opts.pid ? tr('Attaching to process {0}…', opts.pid) : tr('Starting {0}…', currentProfile() ?? tr('program'))}\n`,
    'info',
  );
  // Visual Studio style: debugging has its own window layout (Locals, Call
  // Stack, Registers, Debug Console) next to the Output, which stays visible.
  layoutActions.setMode('debug');
  try {
    if (opts.pid === undefined) {
      // A profile with `before` (a client) needs that program (its server) running.
      const spec = await buildApi.runSpec({ profile: currentProfile(), file: activeDoc()?.path }).catch(() => null);
      const started = spec ? await startBefore(spec) : null;
      if (started && spec?.before)
        appendConsole(
          started === 'started'
            ? tr('Started {0} first (in the Terminal).\n', spec.before.title)
            : tr('{0} is already running (in the Terminal).\n', spec.before.title),
          'info',
        );
    }
    const sources = await gdbSources();
    const r = await debugApi.start({
      profile: currentProfile(),
      file: activeDoc()?.path,
      pid: opts.pid,
      args,
      breakpoints: sources.map(({ path, breakpoints }) => ({ path, breakpoints })),
      functionBreakpoints: breakpoints.functions.filter((f) => f.enabled).map((f) => ({ name: f.name })),
      instructionBreakpoints: breakpoints.instructions
        .filter((b) => b.enabled)
        .map((b) => ({ instructionReference: b.address })),
      exceptionFilters: exceptionFilters(),
      stopOnEntry: opts.stopOnEntry,
      externalConsole: settings.get<boolean>('debug.externalConsole'),
      justMyCode: settings.get<boolean>('debug.justMyCode'),
      disassemblyFlavor: settings.get<'intel' | 'att'>('debug.disassemblyFlavor'),
    });
    batch(() => {
      // The program may already have stopped (breakpoint hit during launch).
      setState({ session: r.session, title: r.title, arch: r.arch });
      if (state.status === 'starting') setState('status', 'running');
    });
    // Results come back in the order the sources went out.
    sources.forEach((s, i) => {
      applyResults(s, r.breakpoints[i]?.result.breakpoints ?? []);
    });
    if (args)
      appendConsole(
        `Arguments: ${args.map(quoteArg).join(' ')}
`,
        'info',
      );
  } catch (e) {
    setState('status', 'idle');
    layoutActions.setMode('design');
    layoutActions.reveal('debug-console');
    appendConsole(`${e}\n`, 'error');
    notify({ message: tr('Debugging could not start'), detail: String(e), severity: 'error' });
  }
}

export async function stopDebugging(): Promise<void> {
  if (!isActive()) return;
  await debugApi.stop().catch(() => {});
  finish(tr('Debugging stopped.'));
}

export async function restartDebugging(): Promise<void> {
  restarting = true;
  try {
    await stopDebugging();
  } finally {
    restarting = false;
  }
  await startDebugging();
}

async function run(command: string, extra: Record<string, unknown> = {}): Promise<void> {
  // While the program runs (a long step, say) there is nothing to continue.
  // GDB would refuse, and its error must not count as a stop.
  if (state.status !== 'stopped' || !state.threadId) return;
  const seq = ++stopSeq;
  try {
    setState('status', 'running');
    await debugApi.request(command, { threadId: state.threadId, ...extra });
  } catch (e) {
    if (seq !== stopSeq || isNotStopped(e)) return;
    setState('status', 'stopped');
    notify({ message: tr('{0} failed', command), detail: String(e), severity: 'error' });
  }
}

export function continueRun(): Promise<void> {
  return run('continue');
}

export async function pause(): Promise<void> {
  if (state.status !== 'running') return;
  await debugApi
    .request('pause', { threadId: state.threadId ?? 1 })
    .catch((e) => notify({ message: tr('Pause failed'), detail: String(e), severity: 'error' }));
}

const granularity = () => (state.instructionStepping ? 'instruction' : 'line');
export const stepOver = () => run('next', { granularity: granularity() });
export const stepInto = () => run('stepIn', { granularity: granularity() });
export const stepOut = () => run('stepOut', { granularity: granularity() });

export function setInstructionStepping(on: boolean): void {
  setState('instructionStepping', on);
  if (on) layoutActions.reveal('disassembly');
}

/** Run to the editor's cursor line. */
export async function runToCursor(path: string, line: number): Promise<void> {
  if (state.status !== 'stopped') return;
  const seq = ++stopSeq;
  setState('status', 'running');
  try {
    await debugApi.request('opcode/runTo', { path, line, threadId: state.threadId });
  } catch (e) {
    if (seq !== stopSeq || isNotStopped(e)) return;
    setState('status', 'stopped');
    notify({ message: tr('Run to cursor failed'), detail: String(e), severity: 'error' });
  }
}

/** Set next statement: move the instruction pointer to a line or address. */
export async function setNextStatement(target: { path: string; line: number } | { address: string }): Promise<void> {
  if (state.status !== 'stopped' || !state.threadId) return;
  try {
    await debugApi.request('opcode/setPc', target);
    await refreshStop(state.threadId);
  } catch (e) {
    notify({ message: tr('Set next statement failed'), detail: String(e), severity: 'error' });
  }
}

/** Evaluate in the selected frame (watch, hover, console). */
export async function evaluate(expression: string, context: 'watch' | 'hover' | 'repl' = 'watch') {
  const f = state.framesReady ? currentFrame() : undefined;
  return debugApi.request<{ result: string; type?: string; variablesReference: number; memoryReference?: string }>(
    'evaluate',
    { expression, context, frameId: f?.id },
  );
}

/** Debug console input: GDB CLI commands (or `print`ed expressions). */
export async function consoleInput(text: string): Promise<void> {
  appendConsole(`> ${text}\n`, 'input');
  try {
    const r = await evaluate(text, 'repl');
    if (r.result) appendConsole(r.result.endsWith('\n') ? r.result : `${r.result}\n`, 'console');
  } catch (e) {
    appendConsole(`${String(e).replace(/^evaluate: /, '')}\n`, 'error');
  }
  if (state.status === 'stopped' && state.threadId) void refreshStop(state.threadId);
}

export function profileLabel(): string {
  return currentProfile() ?? (build.info?.project ? 'program' : tr('current file'));
}
