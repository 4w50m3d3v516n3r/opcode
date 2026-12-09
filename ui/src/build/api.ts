/** Build & run IPC (ADR-011). */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export type ProjectKind = 'cmake' | 'makefile' | 'none';
export type BuildAction = 'configure' | 'build' | 'rebuild' | 'clean' | 'buildFile' | 'test';
export type ViewKind = 'asmIntel' | 'asmAtt' | 'preprocessed';

export interface RunProfile {
  name: string;
  target?: string;
  program?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  arch?: string[];
  before?: string;
}

export interface BuildInfo {
  project: {
    root: string;
    kind: ProjectKind;
    file: { template?: string; gasSyntax?: string; architectures?: string[]; run?: RunProfile[] };
    hasPresets: boolean;
    fileError?: string;
  } | null;
  arch: string;
  config: string;
  buildDir: string | null;
  configured: boolean;
  needsFresh: boolean;
  toolchainReady: boolean;
  toolchainError: string | null;
  targets: { name: string; kind: string; output: string | null }[];
  runProfiles: RunProfile[];
  running: boolean;
}

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: string;
}

export interface Timing {
  output: string;
  source: string | null;
  ms: number;
}

export interface BuildSummary {
  id: number;
  ok: boolean;
  cancelled: boolean;
  durationMs: number;
  errors: number;
  warnings: number;
  problems: Diagnostic[];
  timings: Timing[];
  message: string | null;
  program: string | null;
  /** build/compile_commands.json changed: language servers reload. */
  compileCommandsChanged: boolean;
  /** Build request → first tool process started, ms (perf budget < 50 ms). */
  triggerToSpawnMs: number | null;
  /** `test`: the ctest results (null: no ctest step ran). */
  tests?: { total: number; failed: string[] } | null;
}

export interface LineEvent {
  id: number;
  text: string;
  stream: 'out' | 'err' | 'cmd' | 'info' | 'error';
  section: string;
  problem?: Diagnostic | null;
}

export interface RunSpec {
  title: string;
  program: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  before: RunSpec | null;
}

export interface ViewResult {
  ok: boolean;
  text: string;
  stderr: string;
  command: string;
  map: { lines: [number, number][] } | null;
}

export interface PeInfo {
  file: string;
  headers: [string, string][];
  sections: { name: string; size: number; vma: string; fileOffset: number; flags: string }[];
  imports: { dll: string; functions: string[] }[];
  exports: string[];
  symbols: { address: string; kind: string; name: string }[];
}

export interface TemplateParam {
  id: string;
  label: string;
  type: 'string' | 'boolean' | 'enum';
  default: unknown;
  options: { value: string; label: string }[];
  description?: string;
}

export interface TemplateDef {
  id: string;
  name: string;
  category: 'C/C++' | 'Assembly';
  description: string;
  architectures: string[];
  parameters: TemplateParam[];
  optional: boolean;
}

export interface Created {
  root: string;
  files: string[];
  open: string[];
}

export const buildApi = {
  info: () => invoke<BuildInfo>('build_info'),
  run: (args: { action: BuildAction; file?: string; fresh?: boolean; targets?: string[] }) =>
    invoke<BuildSummary>('build_run', { args }),
  cancel: () => invoke<boolean>('build_cancel'),
  runSpec: (args: { profile?: string; file?: string }) => invoke<RunSpec>('build_run_spec', { args }),
  view: (file: string, kind: ViewKind) => invoke<ViewResult>('build_view', { args: { file, kind } }),
  peInfo: (file: string) => invoke<PeInfo>('build_pe_info', { file }),
  templates: () => invoke<TemplateDef[]>('templates_list'),
  missingPackages: (id: string, values: Record<string, unknown>) =>
    invoke<{ missing: string[]; arch: string; canInstall: boolean; msys2Root?: string }>('templates_missing_packages', {
      args: { id, values },
    }),
  createProject: (id: string, parent: string, name: string, values: Record<string, unknown>) =>
    invoke<Created>('templates_create', { args: { id, parent, name, values } }),
  onStarted: (f: (e: { id: number; action: BuildAction; arch: string; config: string }) => void): Promise<UnlistenFn> =>
    listen('build://started', (e) => f(e.payload as never)),
  onLine: (f: (e: LineEvent) => void): Promise<UnlistenFn> => listen('build://line', (e) => f(e.payload as LineEvent)),
  onProblem: (f: (e: { id: number; problem: Diagnostic }) => void): Promise<UnlistenFn> =>
    listen('build://problem', (e) => f(e.payload as never)),
  onFinished: (f: (e: BuildSummary) => void): Promise<UnlistenFn> =>
    listen('build://finished', (e) => f(e.payload as BuildSummary)),
};
