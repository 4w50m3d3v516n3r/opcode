/** Typed IPC for the toolchain service (core/opcode-app/src/toolchains.rs). */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type ToolState =
  | { state: 'found' }
  | { state: 'missing' }
  | { state: 'tooOld'; min: string }
  | { state: 'broken'; reason: string };

export type ToolReport = {
  id: string;
  name: string;
  toolchain: string;
  required: boolean;
  path: string | null;
  version: string | null;
  source: string | null;
  package: string | null;
} & ToolState;

export interface Environment {
  id: string;
  label: string;
  kind: 'msys2' | 'standalone';
  root?: string;
  subsystem?: 'ucrt64' | 'mingw32';
  bin?: string;
}

export interface EnvReport {
  environment: Environment;
  tools: ToolReport[];
  missingRequired: number;
  canInstall: boolean;
}

export type Fix = { kind: 'installTools'; tools: string[] } | { kind: 'pickPath'; tool: string } | { kind: 'redetect' };

export interface RunOutput {
  command: string;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  spawnError: string | null;
}

export type ProbeResult = {
  id: string;
  title: string;
  steps: RunOutput[];
  hint: string | null;
  fix: Fix | null;
  durationMs: number;
} & ({ state: 'passed' } | { state: 'failed' } | { state: 'skipped'; reason: string });

export interface ToolchainConfig {
  status: 'ready' | 'incomplete';
  environment: Environment;
  tools: Record<string, { path: string; version: string | null }>;
  skipped: string[];
  preferences: { architectures: string[]; gasSyntax: 'intel' | 'att' };
  validatedAtMs: number;
}

export type QuickStatus =
  | { state: 'notConfigured' }
  | { state: 'ready' }
  | { state: 'incomplete' }
  | { state: 'stale'; changed: string[] };

export interface ToolchainStatus {
  /** The active architecture (build.architecture); quick/config are for it. */
  arch: string;
  quick: QuickStatus;
  config: ToolchainConfig | null;
  /** One validated configuration per architecture (Q24). */
  byArch: Record<string, { quick: QuickStatus; config: ToolchainConfig | null }>;
  file: string;
}

export interface Hints {
  msys2Roots?: string[];
  standalone?: string[];
  searchDefaults?: boolean;
  includeX86?: boolean;
  overrides?: Record<string, string>;
}

export interface ProbeDef {
  id: string;
  title: string;
  requires: string[];
  /** Architectures the probe applies to (empty/absent = all). */
  arch?: string[];
}

/** x64 or x86 for an environment (MSYS2 subsystem; standalone defaults to x64). */
export function envArch(e: Environment | undefined): string {
  return e?.subsystem === 'mingw32' ? 'x86' : 'x64';
}
export interface ToolchainDef {
  id: string;
  name: string;
  tools: { id: string; name: string; required: boolean }[];
  probes: ProbeDef[];
}

/** One line of Install-Toolchains.ps1 -Json output. */
export type InstallEvent =
  | { type: 'plan'; steps: string[]; msys2Root: string; log: string }
  | { type: 'step'; id: string; title: string; status: 'start' | 'done' | 'skip'; message?: string }
  | { type: 'progress'; id: string; percent: number }
  | { type: 'log'; message: string; step?: string }
  | { type: 'error'; message: string; log?: string }
  | { type: 'done'; ok: boolean; msys2Root?: string; log?: string };

export interface InstallResult {
  ok: boolean;
  exitCode: number | null;
  done: InstallEvent | null;
  stderr: string[];
}

export const toolchainApi = {
  status: () => invoke<ToolchainStatus>('toolchains_status'),
  definitions: () => invoke<ToolchainDef[]>('toolchains_definitions'),
  detect: (hints: Hints) => invoke<EnvReport[]>('toolchains_detect', { hints }),
  validate: (args: {
    environmentId: string;
    skipped: string[];
    preferences: ToolchainConfig['preferences'];
    hints: Hints;
  }) => invoke<{ report: EnvReport; results: ProbeResult[]; config: ToolchainConfig }>('toolchains_validate', { args }),
  install: (args: {
    components: string[];
    msys2Root?: string;
    packages?: string[];
    arch?: string[];
    dryRun?: boolean;
    upgrade?: boolean;
  }) => invoke<InstallResult>('toolchains_install', { args }),
  cancelInstall: () => invoke<boolean>('toolchains_install_cancel'),
  onProbe: (cb: (r: ProbeResult) => void): Promise<UnlistenFn> =>
    listen<ProbeResult>('toolchains://probe', (e) => cb(e.payload)),
  onInstall: (cb: (e: InstallEvent) => void): Promise<UnlistenFn> =>
    listen<InstallEvent>('toolchains://install', (e) => cb(e.payload)),
  onStatus: (cb: (s: ToolchainStatus) => void): Promise<UnlistenFn> =>
    listen<ToolchainStatus>('toolchains://status', (e) => cb(e.payload)),
};
