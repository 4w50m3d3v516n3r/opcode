/** Debug commands (spec section 6/9), all on the Command Bus. */

import type { UiCommand } from '../core/commands.ts';
import { notify } from '../core/notifications.ts';
import { activeDoc, cursor } from '../editor/editorHost.ts';
import { tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { showInputBox, showQuickPick } from '../workbench/palette.ts';
import { debugApi } from './api.ts';
import { toggleBreakpoint } from './breakpoints.ts';
import {
  clearConsole,
  continueRun,
  debug,
  isActive,
  pause,
  restartDebugging,
  runToCursor,
  setInstructionStepping,
  setNextStatement,
  startDebugging,
  stepInto,
  stepOut,
  stepOver,
  stopDebugging,
} from './session.ts';

function argObj(args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' ? (args as Record<string, unknown>) : {};
}

/** `{ path, line }` from args, else the editor cursor. */
function location(args: unknown): { path: string; line: number } | undefined {
  const a = argObj(args);
  if (typeof a.path === 'string' && typeof a.line === 'number') return { path: a.path, line: a.line };
  const c = cursor();
  return c ? { path: c.doc.path, line: c.line } : undefined;
}

async function attach(args: unknown): Promise<void> {
  const a = argObj(args);
  let pid = typeof a.pid === 'number' ? a.pid : undefined;
  if (pid === undefined) {
    const list = await debugApi.processes();
    const picked = await showQuickPick(
      list
        .filter((p) => p.pid > 4)
        .map((p) => ({ id: String(p.pid), value: p.pid, label: p.name, description: `PID ${p.pid} · ${p.memory}` })),
      { placeholder: tr('Attach to process') },
    );
    pid = picked?.value as number | undefined;
  }
  if (pid !== undefined) await startDebugging({ pid });
}

export const debugCommands: UiCommand[] = [
  {
    id: 'debug.start',
    title: 'Start Debugging',
    category: 'Debug',
    description: 'Build, then debug the current run profile with GDB (continues when paused).',
    handler: () => startDebugging(),
  },
  {
    id: 'debug.startAtMain',
    title: 'Start Debugging and Stop at main',
    category: 'Debug',
    handler: () => startDebugging({ stopOnEntry: true }),
  },
  { id: 'debug.attach', title: 'Attach to Process…', category: 'Debug', handler: attach },
  { id: 'debug.stop', title: 'Stop Debugging', category: 'Debug', handler: () => stopDebugging() },
  { id: 'debug.restart', title: 'Restart Debugging', category: 'Debug', handler: () => restartDebugging() },
  { id: 'debug.continue', title: 'Continue', category: 'Debug', handler: () => continueRun() },
  { id: 'debug.pause', title: 'Pause', category: 'Debug', handler: () => pause() },
  { id: 'debug.stepOver', title: 'Step Over', category: 'Debug', handler: () => stepOver() },
  { id: 'debug.stepInto', title: 'Step Into', category: 'Debug', handler: () => stepInto() },
  { id: 'debug.stepOut', title: 'Step Out', category: 'Debug', handler: () => stepOut() },
  {
    id: 'debug.toggleInstructionStepping',
    title: 'Toggle Instruction Stepping',
    category: 'Debug',
    description: 'Step by instruction instead of by source line.',
    handler: () => setInstructionStepping(!debug.instructionStepping),
  },
  {
    id: 'debug.toggleBreakpoint',
    title: 'Toggle Breakpoint',
    category: 'Debug',
    description: 'Args: { "path", "line" } (default: the cursor line).',
    handler: (args) => {
      const l = location(args);
      if (l) toggleBreakpoint(l.path, l.line);
    },
  },
  {
    id: 'debug.runToCursor',
    title: 'Run to Cursor',
    category: 'Debug',
    handler: (args) => {
      const l = location(args);
      if (l) return runToCursor(l.path, l.line);
    },
  },
  {
    id: 'debug.setNextStatement',
    title: 'Set Next Statement (Set RIP)',
    category: 'Debug',
    description: 'Move the instruction pointer to the cursor line without running code in between.',
    handler: (args) => {
      const a = argObj(args);
      if (typeof a.address === 'string') return setNextStatement({ address: a.address });
      const l = location(args);
      if (l) return setNextStatement(l);
    },
  },
  {
    id: 'debug.showCallStack',
    title: 'Show Call Stack',
    category: 'Debug',
    handler: () => layoutActions.reveal('callstack'),
  },
  {
    id: 'debug.showVariables',
    title: 'Show Variables',
    category: 'Debug',
    handler: () => layoutActions.reveal('variables'),
  },
  {
    id: 'debug.showWatch',
    title: 'Show Watch',
    category: 'Debug',
    handler: () => layoutActions.reveal('watch'),
  },
  {
    id: 'debug.showBreakpoints',
    title: 'Show Breakpoints',
    category: 'Debug',
    handler: () => layoutActions.reveal('breakpoints'),
  },
  {
    id: 'debug.showModules',
    title: 'Show Modules',
    category: 'Debug',
    handler: () => layoutActions.reveal('modules'),
  },
  {
    id: 'debug.setProgramArguments',
    title: 'Set Program Arguments…',
    category: 'Debug',
    description: 'Command-line arguments for Start, Restart and Run. Args: { "arguments": "a \\"b c\\"" }.',
    handler: async (args) => {
      const { programArgsText, setProgramArgsText } = await import('./programArgs.ts');
      const given = argObj(args).arguments;
      const text =
        typeof given === 'string'
          ? given
          : await showInputBox({
              prompt: tr('Program arguments (quote arguments with spaces; empty uses the run profile’s)'),
              value: programArgsText(),
            });
      if (text !== undefined) setProgramArgsText(text);
    },
  },
  {
    id: 'debug.showDisassembly',
    title: 'Show Disassembly',
    category: 'Debug',
    handler: () => layoutActions.reveal('disassembly'),
  },
  {
    id: 'debug.showRegisters',
    title: 'Show Registers',
    category: 'Debug',
    handler: () => layoutActions.reveal('registers'),
  },
  {
    id: 'debug.showRawStack',
    title: 'Show Raw Stack',
    category: 'Debug',
    handler: () => layoutActions.reveal('raw-stack'),
  },
  {
    id: 'debug.showMemory',
    title: 'Show Memory…',
    category: 'Debug',
    description: 'Args: { "expression" } (default: $rsp).',
    handler: async (args) => {
      const e = argObj(args).expression;
      const { showMemory } = await import('./MemoryView.tsx');
      await showMemory(typeof e === 'string' ? e : debug.arch === 'x86' ? '$esp' : '$rsp');
    },
  },
  {
    id: 'debug.showConsole',
    title: 'Show Debug Console',
    category: 'Debug',
    handler: () => layoutActions.reveal('debug-console'),
  },
  { id: 'debug.clearConsole', title: 'Clear Debug Console', category: 'Debug', handler: () => clearConsole() },
  {
    id: 'debug.evaluate',
    title: 'Evaluate Expression',
    category: 'Debug',
    description: 'Args: { "expression" }; evaluates in the selected frame.',
    handler: async (args) => {
      if (!isActive()) return notify({ message: tr('Not debugging.'), severity: 'info' });
      const e = argObj(args).expression;
      const { evaluate } = await import('./session.ts');
      return evaluate(typeof e === 'string' ? e : activeDoc() ? (cursor()?.word ?? '') : '', 'watch');
    },
  },
];
