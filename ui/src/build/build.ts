/** Build & run controller: log sections, Problems, run profiles, tasks. */

import { batch } from 'solid-js';
import { createStore } from 'solid-js/store';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { startTask, type TaskHandle } from '../core/tasks.ts';
import { saveAll } from '../editor/documents.ts';
import { activeDoc } from '../editor/editorHost.ts';
import { mark, tr, trn } from '../i18n/i18n.ts';
import { clearOwner, type Problem, setFileProblems } from '../problems/problems.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { workspace } from '../workspace/workspace.ts';
import {
  type BuildAction,
  type BuildInfo,
  type BuildSummary,
  buildApi,
  type Diagnostic,
  type LineEvent,
  type RunSpec,
} from './api.ts';

export interface LogLine {
  text: string;
  stream: LineEvent['stream'];
  problem?: Diagnostic;
}

export interface LogSection {
  name: string;
  lines: LogLine[];
  errors: number;
  warnings: number;
  collapsed: boolean;
}

interface BuildState {
  info: BuildInfo | null;
  running: { id: number; action: BuildAction } | null;
  sections: LogSection[];
  last: BuildSummary | null;
  /** Run profile chosen by the user (name); default: the first. */
  profile: string | null;
}

const [state, setState] = createStore<BuildState>({
  info: null,
  running: null,
  sections: [],
  last: null,
  profile: null,
});

export const build = state;

const OWNER = 'build';
const MAX_LINES_PER_SECTION = 20_000;
let problemsByFile = new Map<string, Problem[]>();
let task: TaskHandle | null = null;

function section(name: string): number {
  const i = state.sections.findIndex((s) => s.name === name);
  if (i >= 0) return i;
  setState('sections', state.sections.length, { name, lines: [], errors: 0, warnings: 0, collapsed: false });
  return state.sections.length - 1;
}

function toProblem(d: Diagnostic): Problem {
  return {
    severity: d.severity === 'info' ? 'info' : d.severity,
    message: d.message,
    line: Math.max(d.line, 1),
    column: Math.max(d.column, 1),
    endLine: Math.max(d.line, 1),
    endColumn: Math.max(d.column, 1) + 1,
    source: d.source,
  };
}

export async function refreshInfo(): Promise<BuildInfo | null> {
  try {
    const info = await buildApi.info();
    setState('info', info);
    return info;
  } catch (e) {
    log.error(`build info: ${e}`);
    return null;
  }
}

let listening = false;

export async function initBuild(): Promise<void> {
  if (listening) return;
  listening = true;
  await Promise.all([
    buildApi.onStarted((e) => {
      batch(() => {
        setState({ running: { id: e.id, action: e.action }, sections: [], last: null });
        problemsByFile = new Map();
        clearOwner(OWNER);
      });
    }),
    buildApi.onLine((e) => {
      const i = section(e.section);
      if ((state.sections[i]?.lines.length ?? 0) >= MAX_LINES_PER_SECTION) return;
      const problem = e.problem ?? undefined;
      batch(() => {
        setState('sections', i, 'lines', (l) => [...l, { text: e.text, stream: e.stream, problem }]);
        if (problem?.severity === 'error') setState('sections', i, 'errors', (n) => n + 1);
        else if (problem?.severity === 'warning') setState('sections', i, 'warnings', (n) => n + 1);
      });
    }),
    buildApi.onProblem(({ problem }) => {
      const list = problemsByFile.get(problem.file) ?? [];
      list.push(toProblem(problem));
      problemsByFile.set(problem.file, list);
      setFileProblems(problem.file, OWNER, [...list]);
    }),
    buildApi.onFinished((s) => {
      setState({ running: null, last: s });
      // clangd reads compile_commands.json when files open; restart it so
      // open editors get the project's flags (include paths, standard).
      if (s.compileCommandsChanged) void import('../lsp/manager.ts').then((m) => m.restartServers());
    }),
  ]);
  settings.onChange((keys) => {
    if (keys.includes('build.configuration') || keys.includes('build.architecture')) void refreshInfo();
  });
  await refreshInfo();
}

function activeFile(): string | undefined {
  return activeDoc()?.path;
}

const TITLES: Record<BuildAction, string> = {
  configure: mark('Configure'),
  build: mark('Build'),
  rebuild: mark('Rebuild'),
  clean: mark('Clean'),
  buildFile: mark('Build file'),
  test: mark('Build and test'),
};

/** Run a build action; resolves with the summary (or null if it could not start). */
const finishedListeners = new Set<(s: BuildSummary) => void>();

/** Every finished build (plugins' `build.onDidFinish`). */
export function onBuildFinished(l: (s: BuildSummary) => void): () => void {
  finishedListeners.add(l);
  return () => finishedListeners.delete(l);
}

export async function runBuild(action: BuildAction, opts: { fresh?: boolean } = {}): Promise<BuildSummary | null> {
  if (state.running) {
    notify({ message: tr('A build is already running.'), severity: 'info' });
    return null;
  }
  await saveAll();
  const info = state.info ?? (await refreshInfo());
  const file = activeFile();
  if (info?.project?.kind !== 'cmake' && info?.project?.kind !== 'makefile' && !file) {
    notify({
      message: tr('Nothing to build'),
      detail: tr('Open a CMake folder, or open a C, C++, NASM or GAS file to build it on its own.'),
      severity: 'info',
    });
    return null;
  }
  layoutActions.reveal('build-log');
  task = startTask({
    title: tr(TITLES[action]),
    message: `${settings.get<string>('build.architecture')} ${settings.get<string>('build.configuration')}`,
    onCancel: () => void buildApi.cancel(),
  });
  try {
    const summary = await buildApi.run({ action, file, fresh: opts.fresh });
    const what = tr(TITLES[action]);
    if (summary.cancelled) task.finish('cancelled', 'cancelled');
    else if (summary.ok)
      task.finish('done', summary.warnings ? trn(summary.warnings, '{0} warning', '{0} warnings') : tr('succeeded'));
    else {
      task.finish('failed', summary.errors ? trn(summary.errors, '{0} error', '{0} errors') : tr('failed'));
      if (summary.message) notify({ message: tr('{0} failed', what), detail: summary.message, severity: 'error' });
      else if (summary.errors) layoutActions.reveal('problems');
    }
    void refreshInfo();
    for (const l of finishedListeners) l(summary);
    return summary;
  } catch (e) {
    task.finish('failed', String(e));
    setState('running', null);
    notify({ message: tr('{0} could not start', tr(TITLES[action])), detail: String(e), severity: 'error' });
    return null;
  } finally {
    task = null;
  }
}

export function cancelBuild(): void {
  void buildApi.cancel();
}

export function selectProfile(name: string | null): void {
  setState('profile', name);
}

export function currentProfile(): string | undefined {
  const names = state.info?.runProfiles.map((p) => p.name) ?? [];
  return state.profile && names.includes(state.profile) ? state.profile : names[0];
}

/** Terminal sessions of programs started as another profile's `before`, by program path. */
const beforeSessions = new Map<string, number>();

async function startProgram(spec: RunSpec): Promise<number | undefined> {
  const { createTerminal } = await import('../terminal/terminals.ts');
  layoutActions.reveal('terminal');
  const s = await createTerminal({
    program: { path: spec.program, args: spec.args, cwd: spec.cwd, env: spec.env, title: spec.title },
  });
  return s?.id;
}

/** Start the program a run profile names as `before` (a server before its
 * client) in a terminal, unless the one started earlier is still running.
 * Returns what happened, for the caller's log. */
export async function startBefore(spec: RunSpec): Promise<'started' | 'running' | null> {
  const b = spec.before;
  if (!b) return null;
  const { getSession } = await import('../terminal/terminals.ts');
  const key = b.program.toLowerCase();
  const old = getSession(beforeSessions.get(key) ?? null);
  if (old && !old.exited) return 'running';
  const id = await startProgram(b);
  if (id === undefined) throw new Error(tr("Could not start '{0}'.", b.title));
  beforeSessions.set(key, id);
  // Give it a moment to start listening before the client connects.
  await new Promise((r) => setTimeout(r, 600));
  return 'started';
}

/** Run (optionally building first) the current run profile in a terminal. */
export async function runProgram(opts: { build: boolean }): Promise<void> {
  if (opts.build) {
    const s = await runBuild('build');
    if (!s?.ok) return;
  }
  try {
    const spec = await buildApi.runSpec({ profile: currentProfile(), file: activeFile() });
    const { programArgsOverride } = await import('../debug/programArgs.ts');
    const args = programArgsOverride();
    if (args) spec.args = args;
    await startBefore(spec);
    await startProgram(spec);
  } catch (e) {
    notify({ message: tr('Cannot run'), detail: String(e), severity: 'error' });
  }
}

export function toggleSection(name: string): void {
  const i = state.sections.findIndex((s) => s.name === name);
  if (i >= 0) setState('sections', i, 'collapsed', (c) => !c);
}

export function clearLog(): void {
  setState('sections', []);
}

export function workspaceName(): string {
  return workspace()?.name ?? '';
}
