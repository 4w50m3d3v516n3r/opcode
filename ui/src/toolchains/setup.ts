/**
 * Toolchain Setup controller: detect → choose → install → validate, with a
 * repair loop (spec §5). The core decides what is "ready"; this only drives
 * the steps and keeps the UI state.
 */

import { createStore, produce, reconcile } from 'solid-js/store';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { startTask, type TaskHandle } from '../core/tasks.ts';
import { tr } from '../i18n/i18n.ts';
import {
  type EnvReport,
  type Fix,
  type Hints,
  type InstallEvent,
  type ProbeResult,
  type ToolchainConfig,
  type ToolchainDef,
  type ToolchainStatus,
  toolchainApi,
} from './api.ts';

export interface InstallStep {
  id: string;
  title: string;
  status: 'start' | 'done' | 'skip' | 'fail';
  message?: string;
}

interface SetupState {
  status: ToolchainStatus | null;
  defs: ToolchainDef[];
  reports: EnvReport[];
  selected: string | null;
  phase: 'idle' | 'detecting' | 'installing' | 'validating';
  probes: Record<string, ProbeResult | 'running'>;
  validated: { ok: boolean; at: number } | null;
  skipped: string[];
  hints: Required<Pick<Hints, 'msys2Roots' | 'standalone' | 'overrides'>> & { includeX86: boolean };
  preferences: ToolchainConfig['preferences'];
  install: { steps: InstallStep[]; log: string[]; error?: string; logFile?: string; ok?: boolean } | null;
  installRoot: string;
}

const [state, setState] = createStore<SetupState>({
  status: null,
  defs: [],
  reports: [],
  selected: null,
  phase: 'idle',
  probes: {},
  validated: null,
  skipped: [],
  hints: { msys2Roots: [], standalone: [], overrides: {}, includeX86: false },
  preferences: { architectures: ['x64'], gasSyntax: 'intel' },
  install: null,
  installRoot: 'C:\\msys64',
});

export { state as setup };

const MAX_LOG = 400;
let listening = false;
let installTask: TaskHandle | undefined;

export function selectedReport(): EnvReport | undefined {
  return state.reports.find((r) => r.environment.id === state.selected);
}

export async function initSetup(): Promise<ToolchainStatus> {
  const [status, defs] = await Promise.all([toolchainApi.status(), toolchainApi.definitions()]);
  setState({ status, defs });
  if (status.config) {
    setState('preferences', status.config.preferences);
    setState('skipped', status.config.skipped);
  }
  if (!listening) {
    listening = true;
    await toolchainApi.onStatus((s) => setState('status', s));
    await toolchainApi.onProbe((r) => setState('probes', r.id, r));
    await toolchainApi.onInstall(onInstallEvent);
  }
  return status;
}

/** Re-read the status for the active architecture (after the selector changes). */
export async function refreshStatus(): Promise<void> {
  try {
    setState('status', await toolchainApi.status());
  } catch {}
}

function onInstallEvent(e: InstallEvent): void {
  if (!state.install) return;
  switch (e.type) {
    case 'plan':
      setState('install', 'logFile', e.log);
      break;
    case 'step':
      setState(
        'install',
        'steps',
        produce((steps) => {
          const s = steps.find((x) => x.id === e.id);
          if (s) Object.assign(s, { status: e.status, message: e.message ?? s.message });
          else steps.push({ id: e.id, title: e.title, status: e.status, message: e.message });
        }),
      );
      installTask?.update({ message: `${tr(e.title)}${e.status === 'start' ? '…' : ` ${e.status}`}` });
      break;
    case 'log':
      setState(
        'install',
        'log',
        produce((l) => {
          l.push(e.message);
          if (l.length > MAX_LOG) l.splice(0, l.length - MAX_LOG);
        }),
      );
      break;
    case 'error':
      setState('install', 'error', e.message);
      setState('install', 'steps', (s) => s.status === 'start', 'status', 'fail');
      break;
    case 'done':
      setState('install', 'ok', e.ok);
      break;
  }
}

export async function detect(): Promise<void> {
  setState('phase', 'detecting');
  try {
    const reports = await toolchainApi.detect({ ...state.hints, searchDefaults: true });
    setState('reports', reconcile(reports, { key: 'environment' }));
    const current = state.status?.config?.environment.id;
    const keep = reports.find((r) => r.environment.id === (state.selected ?? current));
    setState('selected', keep?.environment.id ?? reports[0]?.environment.id ?? null);
    const root = reports.find((r) => r.environment.kind === 'msys2')?.environment.root;
    if (root) setState('installRoot', root);
  } catch (e) {
    notify({ message: tr('Toolchain detection failed'), detail: String(e), severity: 'error' });
  } finally {
    setState('phase', 'idle');
  }
}

export async function validate(): Promise<boolean> {
  const env = selectedReport();
  if (!env) return false;
  setState('phase', 'validating');
  setState('validated', null);
  const ids = state.defs.flatMap((d) => d.probes.map((p) => p.id));
  setState('probes', reconcile(Object.fromEntries(ids.map((id) => [id, 'running' as const]))));
  try {
    const r = await toolchainApi.validate({
      environmentId: env.environment.id,
      skipped: [...state.skipped],
      preferences: { ...state.preferences },
      hints: { ...state.hints, searchDefaults: false },
    });
    // Refresh the tool list with what validation saw.
    setState('reports', (x) => x.environment.id === env.environment.id, reconcile(r.report));
    const ok = r.config.status === 'ready';
    setState('validated', { ok, at: Date.now() });
    if (ok)
      notify({
        message: tr('Toolchain ready'),
        detail: tr('{0}: all probes passed.', r.config.environment.label),
        severity: 'success',
      });
    return ok;
  } catch (e) {
    notify({ message: tr('Validation could not run'), detail: String(e), severity: 'error' });
    return false;
  } finally {
    setState('phase', 'idle');
  }
}

/** Run the installer, then (repair loop) detect and validate again. */
export async function install(args: {
  components: string[];
  packages?: string[];
  msys2Root?: string;
  upgrade?: boolean;
}): Promise<void> {
  if (state.phase !== 'idle') return;
  setState('phase', 'installing');
  setState('install', { steps: [], log: [] });
  installTask = startTask({ title: tr('Installing toolchain'), onCancel: () => void toolchainApi.cancelInstall() });
  let ok = false;
  try {
    const arch = state.preferences.architectures;
    const r = await toolchainApi.install({ ...args, arch });
    ok = r.ok;
    setState('install', 'ok', r.ok);
    if (!r.ok && !state.install?.error)
      setState('install', 'error', r.stderr.slice(-3).join('\n') || tr('installer exited with {0}', r.exitCode));
  } catch (e) {
    setState('install', 'error', String(e));
  } finally {
    installTask?.finish(ok ? 'done' : 'failed', ok ? tr('Installed') : state.install?.error);
    installTask = undefined;
    setState('phase', 'idle');
  }
  log.info(`toolchain install finished (ok: ${ok})`);
  if (ok) {
    if (args.msys2Root) setState('hints', 'msys2Roots', (r) => [...new Set([...r, args.msys2Root as string])]);
    await detect();
    await validate();
  }
}

/** Install every missing tool of the selected MSYS2 environment. */
export function installMissing(tools?: string[]): Promise<void> {
  const env = selectedReport();
  if (!env?.canInstall) return Promise.resolve();
  const wanted = env.tools.filter((t) => t.state !== 'found' && t.package && (!tools || tools.includes(t.id)));
  const packages = [...new Set(wanted.map((t) => t.package as string))];
  // A tool that is too old needs a full MSYS2 update (no partial upgrades).
  const upgrade = wanted.some((t) => t.state === 'tooOld');
  return install({ components: [], packages, msys2Root: env.environment.root, upgrade });
}

/** Fresh machine: install MSYS2 and the whole toolchain. */
export function installEverything(): Promise<void> {
  return install({ components: ['msys2', 'gcc', 'cmake', 'nasm', 'clangd'], msys2Root: state.installRoot });
}

export function toggleSkip(toolId: string): void {
  setState('skipped', (s) => (s.includes(toolId) ? s.filter((x) => x !== toolId) : [...s, toolId]));
}

export function setPreference<K extends keyof ToolchainConfig['preferences']>(
  k: K,
  v: ToolchainConfig['preferences'][K],
): void {
  setState('preferences', k, v);
  if (k === 'architectures') setState('hints', 'includeX86', (v as string[]).includes('x86'));
}

export function setInstallRoot(root: string): void {
  setState('installRoot', root);
}

export async function pointToFolder(): Promise<void> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, title: tr('MSYS2 root or MinGW-w64 folder') });
  if (typeof picked !== 'string') return;
  setState('hints', 'standalone', (s) => [...new Set([...s, picked])]);
  await detect();
  const found = state.reports.find(
    (r) =>
      r.environment.root?.toLowerCase() === picked.toLowerCase() ||
      r.environment.bin?.toLowerCase().startsWith(picked.toLowerCase()),
  );
  if (found) setState('selected', found.environment.id);
  else
    notify({
      message: tr('No toolchain in that folder'),
      detail: tr('{0} is neither an MSYS2 root nor a MinGW-w64 folder (no gcc.exe found).', picked),
      severity: 'warning',
    });
}

export async function pointToTool(toolId: string): Promise<void> {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({
    title: tr('Select {0}.exe or its folder', toolId),
    filters: [{ name: tr('Programs'), extensions: ['exe'] }],
  });
  if (typeof picked !== 'string') return;
  setState('hints', 'overrides', toolId, picked);
  setState('skipped', (s) => s.filter((x) => x !== toolId));
  await detect();
}

export function applyFix(fix: Fix): Promise<void> {
  switch (fix.kind) {
    case 'installTools':
      return installMissing(fix.tools);
    case 'pickPath':
      return pointToTool(fix.tool);
    case 'redetect':
      return detect();
  }
}

export function selectEnvironment(id: string): void {
  setState('selected', id);
  setState('validated', null);
  setState('probes', reconcile({}));
}
