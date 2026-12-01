/** Debug IPC (ADR-002): GDB DAP through the core's proxy. */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface SourceBreakpoint {
  line: number;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

export interface StartArgs {
  profile?: string;
  file?: string;
  pid?: number;
  /** Replace the run profile's program arguments. */
  args?: string[];
  breakpoints: { path: string; breakpoints: SourceBreakpoint[] }[];
  functionBreakpoints: { name: string }[];
  instructionBreakpoints: { instructionReference: string }[];
  exceptionFilters: string[];
  stopOnEntry?: boolean;
  externalConsole?: boolean;
  justMyCode?: boolean;
  disassemblyFlavor?: 'intel' | 'att';
}

export interface StartResult {
  session: number;
  capabilities: Record<string, unknown>;
  breakpoints: { path: string; result: { breakpoints?: DapBreakpoint[]; error?: string } }[];
  functionBreakpoints: { breakpoints?: DapBreakpoint[] };
  program: string | null;
  title: string;
  arch: string;
}

export interface DapBreakpoint {
  id?: number;
  verified: boolean;
  line?: number;
  message?: string;
  reason?: string;
  source?: { path?: string };
  instructionReference?: string;
}

export interface DebugEvent {
  session: number;
  event: string;
  body: Record<string, unknown> | null;
}

export interface StackFrame {
  id: number;
  name: string;
  line: number;
  column: number;
  source?: { name?: string; path?: string };
  instructionPointerReference?: string;
  moduleId?: string;
}

export interface Scope {
  name: string;
  variablesReference: number;
  presentationHint?: string;
  expensive?: boolean;
}

export interface Variable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  memoryReference?: string;
  evaluateName?: string;
}

export interface Register {
  name: string;
  size: number;
  kind: 'int' | 'flags' | 'float' | 'vector' | 'other';
  value: string;
  symbol?: string;
  flags?: Record<string, number>;
  text?: string;
  lanes?: Record<string, (number | string)[]>;
}

export interface RegisterGroups {
  groups: { group: string; registers: Register[] }[];
  pc: string;
  changed?: string[];
}

export interface StackSlot {
  address: string;
  value: string;
  symbol: string | null;
  frame: string | null;
  notes: string[];
}

export interface FrameInfo {
  level: number;
  name: string;
  pc: string;
  sp: string | null;
  cfa: string | null;
  unwindInfo: boolean | null;
}

export interface Instruction {
  address: string;
  instruction: string;
  instructionBytes?: string;
  symbol?: string;
  line?: number;
  location?: { name?: string; path?: string };
}

export const debugApi = {
  start: (args: StartArgs) => invoke<StartResult>('debug_start', { args }),
  request: <T = Record<string, unknown>>(command: string, args?: unknown) =>
    invoke<T>('debug_request', { command, args: args ?? null }),
  stop: () => invoke<void>('debug_stop'),
  processes: () => invoke<{ name: string; pid: number; memory: string }[]>('debug_processes'),
  onEvent: (f: (e: DebugEvent) => void): Promise<UnlistenFn> =>
    listen<DebugEvent>('debug://event', (e) => f(e.payload)),
};
