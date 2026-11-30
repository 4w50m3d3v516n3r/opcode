/** Breakpoints: per file (line, condition, hit count, log message), function
 * breakpoints, instruction breakpoints, C++ exception filters and data
 * watchpoints. Kept per workspace (browser storage) and pushed to GDB while a
 * session runs. */
import { createEffect, createRoot, on } from 'solid-js';
import { createStore, produce, reconcile } from 'solid-js/store';
import { keyOf } from '../editor/documents.ts';
import { workspace } from '../workspace/workspace.ts';
import type { DapBreakpoint, SourceBreakpoint } from './api.ts';

export interface LineBreakpoint extends SourceBreakpoint {
  enabled: boolean;
  /** From GDB during a session; undefined = not sent yet. */
  verified?: boolean;
  message?: string;
}

export interface Watchpoint {
  expression: string;
  access: 'write' | 'read' | 'readWrite';
  id?: number;
}

interface State {
  files: Record<string, { path: string; items: LineBreakpoint[] }>;
  functions: { name: string; enabled: boolean; verified?: boolean }[];
  instructions: { address: string; enabled: boolean }[];
  exceptions: { throw: boolean; catch: boolean };
  watchpoints: Watchpoint[];
}

const empty = (): State => ({
  files: {},
  functions: [],
  instructions: [],
  exceptions: { throw: false, catch: false },
  watchpoints: [],
});
const [state, setState] = createStore<State>(empty());
export const breakpoints = state;

type Listener = (path: string | null) => void;
const listeners = new Set<Listener>();
/** Called with the file whose breakpoints changed (null: functions/exceptions/instructions). */
export function onBreakpointsChanged(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
function changed(path: string | null): void {
  save();
  for (const l of listeners) l(path);
}

function storageKey(): string | null {
  const root = workspace()?.root;
  return root ? `opcode.breakpoints.${root.toLowerCase()}` : null;
}

function save(): void {
  const k = storageKey();
  if (!k) return;
  try {
    const plain = JSON.parse(JSON.stringify(state)) as State;
    for (const f of Object.values(plain.files))
      for (const b of f.items) {
        delete b.verified;
        delete b.message;
      }
    localStorage.setItem(k, JSON.stringify(plain));
  } catch {}
}

/** Load the workspace's breakpoints now and whenever another folder opens. */
export function initBreakpoints(): void {
  createRoot(() =>
    createEffect(
      on(
        () => workspace()?.root,
        () => loadBreakpoints(),
      ),
    ),
  );
}

/** Load the workspace's breakpoints (on folder open). */
export function loadBreakpoints(): void {
  const k = storageKey();
  let next = empty();
  try {
    const raw = k ? localStorage.getItem(k) : null;
    if (raw) next = { ...empty(), ...(JSON.parse(raw) as Partial<State>) } as State;
  } catch {}
  setState(reconcile(next));
  for (const l of listeners) l(null);
}

export function fileBreakpoints(path: string): LineBreakpoint[] {
  return state.files[keyOf(path)]?.items ?? [];
}

export function toggleBreakpoint(path: string, line: number): void {
  const k = keyOf(path);
  setState(
    produce((s) => {
      const f = (s.files[k] ??= { path, items: [] });
      const i = f.items.findIndex((b) => b.line === line);
      if (i >= 0) f.items.splice(i, 1);
      else f.items.push({ line, enabled: true });
      f.items.sort((a, b) => a.line - b.line);
      if (!f.items.length) delete s.files[k];
    }),
  );
  changed(path);
}

export function updateBreakpoint(path: string, line: number, patch: Partial<LineBreakpoint>): void {
  const k = keyOf(path);
  setState(
    produce((s) => {
      const f = (s.files[k] ??= { path, items: [] });
      let b = f.items.find((x) => x.line === line);
      if (!b) {
        b = { line, enabled: true };
        f.items.push(b);
        f.items.sort((a, c) => a.line - c.line);
      }
      Object.assign(b, patch);
      for (const key of ['condition', 'hitCondition', 'logMessage'] as const) if (b[key] === '') delete b[key];
    }),
  );
  changed(path);
}

export function removeAllBreakpoints(): void {
  const paths = Object.values(state.files).map((f) => f.path);
  setState('files', reconcile({}));
  for (const p of paths) changed(p);
}

/** GDB's answer for a file: verified flags and the lines it moved them to. */
export function applyVerification(path: string, results: DapBreakpoint[]): void {
  const k = keyOf(path);
  setState(
    produce((s) => {
      const f = s.files[k];
      if (!f) return;
      const enabled = f.items.filter((b) => b.enabled);
      enabled.forEach((b, i) => {
        const r = results[i];
        if (!r) return;
        b.verified = r.verified;
        b.message =
          r.message ??
          (r.verified ? undefined : r.reason === 'pending' ? 'No code at this line yet (pending)' : undefined);
      });
    }),
  );
}

export function clearVerification(): void {
  setState(
    produce((s) => {
      for (const f of Object.values(s.files))
        for (const b of f.items) {
          b.verified = undefined;
          b.message = undefined;
        }
    }),
  );
}

export function addFunctionBreakpoint(name: string): void {
  setState('functions', (l) => [...l, { name, enabled: true }]);
  changed(null);
}

export function removeFunctionBreakpoint(name: string): void {
  setState('functions', (l) => l.filter((f) => f.name !== name));
  changed(null);
}

export function toggleInstructionBreakpoint(address: string): void {
  setState('instructions', (l) =>
    l.some((b) => b.address === address) ? l.filter((b) => b.address !== address) : [...l, { address, enabled: true }],
  );
  changed(null);
}

export function setExceptionFilter(filter: 'throw' | 'catch', on: boolean): void {
  setState('exceptions', filter, on);
  changed(null);
}

export function setWatchpoints(list: Watchpoint[]): void {
  setState('watchpoints', reconcile(list));
  save();
}

/** Arguments for `debug_start` / `setBreakpoints`. */
export function enabledSourceBreakpoints(): { path: string; breakpoints: SourceBreakpoint[] }[] {
  return Object.values(state.files).map((f) => ({
    path: f.path,
    breakpoints: f.items
      .filter((b) => b.enabled)
      .map(({ line, condition, hitCondition, logMessage }) => ({ line, condition, hitCondition, logMessage })),
  }));
}

export function exceptionFilters(): string[] {
  return (['throw', 'catch'] as const).filter((f) => state.exceptions[f]);
}
