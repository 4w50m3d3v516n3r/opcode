/** Claude flows and commands: chat, context actions ("Ask Claude about…"),
 *  New Plugin with Claude, installing Claude Code and signing in. */

import type { UiCommand } from '../core/commands.ts';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { language, tr } from '../i18n/i18n.ts';
import { activeDocument } from '../plugins/bridge.ts';
import { debugState } from '../plugins/host.ts';
import { problems } from '../problems/problems.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { showInputBox } from '../workbench/palette.ts';
import { workspace } from '../workspace/workspace.ts';
import { claudeApi } from './api.ts';
import { startSession } from './session.ts';

/** Tools a plugin session may use without asking, when the user ticked the box. */
export const PLUGIN_SESSION_TOOLS = [
  'mcp__opcode__plugin_load',
  'mcp__opcode__plugin_reload',
  'mcp__opcode__plugin_unload',
  'mcp__opcode__run_plugin_tests',
];

const PLUGIN_SYSTEM_PROMPT =
  'You are building an Opcode IDE plugin in the current folder. CLAUDE.md there explains the manifest, the API, ' +
  'permissions and the workflow. Use the opcode MCP tools: plugin_validate, then plugin_load, then plugin_logs ' +
  '(and run_plugin_tests when the plugin has tests); fix and repeat until everything is clean. Stay inside this folder.';

export async function startPluginSession(opts: {
  request: string;
  name: string;
  kinds: string[];
  autoLoad: boolean;
}): Promise<string> {
  const ws = await ipc.pluginDevScaffold({
    name: opts.name,
    request: opts.request,
    kinds: opts.kinds,
  });
  const kinds = opts.kinds.length ? `\nContribution types I have in mind: ${opts.kinds.join(', ')}.` : '';
  const prompt =
    `Build this Opcode plugin (id "${ws.id}"):\n\n${opts.request}${kinds}\n\n` +
    'Read CLAUDE.md first. The workspace already contains plugin.json, extension.js, the API typings in types/, ' +
    'docs/PLUGIN_GUIDE.md and three reference plugins in reference/. When the plugin validates, loads without ' +
    'errors and its tests pass, give me a short summary of what it does and how to try it.';
  return startSession({
    title: tr('Plugin: {0}', ws.id),
    kind: 'plugin',
    plugin: ws.id,
    cwd: ws.dir,
    prompt,
    displayPrompt: opts.request,
    permissionMode: 'acceptEdits',
    systemPrompt: PLUGIN_SYSTEM_PROMPT,
    granted: opts.autoLoad ? PLUGIN_SESSION_TOOLS : [],
  });
}

function cwd(): string {
  return workspace()?.root ?? '.';
}

function chat(title: string, prompt: string): Promise<string> {
  // Claude answers in the language it is asked in.
  const answer = language() === 'de' ? '\n\nAntworte auf Deutsch.' : '';
  return startSession({ title, kind: 'chat', cwd: cwd(), prompt: prompt + answer, displayPrompt: prompt });
}

function fence(lang: string, text: string): string {
  return `\`\`\`${lang}\n${text}\n\`\`\``;
}

function selectionOrLine(): { path: string; lang: string; text: string; line: number } | null {
  const d = activeDocument();
  if (!d) return null;
  if (d.selectedText.trim())
    return { path: d.path, lang: d.languageId, text: d.selectedText, line: d.selection.startLine };
  const lines = d.text.split(/\r?\n/);
  const at = d.selection.startLine;
  return {
    path: d.path,
    lang: d.languageId,
    text: lines.slice(Math.max(0, at - 6), at + 5).join('\n'),
    line: at,
  };
}

function needEditor(): never {
  throw new Error(tr('Open a file and select some code first.'));
}

async function askSelection(): Promise<void> {
  const s = selectionOrLine() ?? needEditor();
  const q = await showInputBox({ prompt: tr('Ask Claude about the selection (empty: explain it)') });
  if (q === undefined) return;
  await chat(
    tr('Selection'),
    `${q.trim() || 'Explain this code.'}\n\nFrom ${s.path} (line ${s.line}):\n${fence(s.lang, s.text)}`,
  );
}

async function askError(): Promise<void> {
  const d = activeDocument() ?? needEditor();
  const file = Object.values(problems).find((f) => f.path.toLowerCase() === d.path.toLowerCase());
  const all = file ? Object.values(file.byOwner).flat() : [];
  const at = d.selection.startLine;
  const p =
    all.find((x) => x.severity === 'error' && x.line === at) ??
    all.find((x) => x.line === at) ??
    all.find((x) => x.severity === 'error');
  if (!p) {
    notify({ message: tr('No compiler error in this file'), severity: 'info' });
    return;
  }
  const lines = d.text.split(/\r?\n/);
  const ctx = lines.slice(Math.max(0, p.line - 8), p.line + 4).join('\n');
  await chat(
    tr('Compiler error'),
    `Why does this ${p.source ?? 'compiler'} error happen, and how do I fix it?\n\n` +
      `${d.path}:${p.line}:${p.column}: ${p.severity}: ${p.message}\n\n${fence(d.languageId, ctx)}`,
  );
}

async function askCrash(): Promise<void> {
  const st = await debugState();
  if (st.status !== 'stopped') {
    notify({
      message: tr('The debugger is not stopped'),
      detail: tr('Ask about a crash when the program has stopped.'),
      severity: 'info',
    });
    return;
  }
  const regs = Object.entries(st.registers)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
  const stack = st.frames
    .map((f, i) => `#${i} ${f.name} ${f.path ? `${f.path}:${f.line}` : (f.address ?? '')}`)
    .join('\n');
  const dis = st.disassembly.map((i) => `${i.address}  ${i.instruction}`).join('\n');
  await chat(
    tr('Crash'),
    `My ${st.arch} program stopped (${st.stopReason ?? 'stopped'}). What went wrong?\n\n` +
      `Call stack:\n${fence('text', stack)}\n\nRegisters:\n${fence('text', regs)}\n\n` +
      `Disassembly around the instruction pointer:\n${fence('asm', dis)}`,
  );
}

async function explainInstructions(): Promise<void> {
  const s = selectionOrLine() ?? needEditor();
  await chat(
    tr('Explain instructions'),
    `Explain this instruction sequence step by step: what each instruction does, which registers and flags it ` +
      `reads and writes, and what the sequence computes as a whole.\n\n${fence(s.lang, s.text)}`,
  );
}

async function convertAsm(): Promise<void> {
  const s = selectionOrLine() ?? needEditor();
  const gasSyntax = settings.get<string>('toolchains.gasSyntax') ?? 'intel';
  const to =
    s.lang === 'nasm'
      ? `GNU as (GAS) ${gasSyntax === 'att' ? 'AT&T syntax' : 'Intel syntax with .intel_syntax noprefix'}`
      : 'NASM';
  await chat(
    tr('Convert assembly'),
    `Convert this ${s.lang === 'nasm' ? 'NASM' : 'GAS'} code to ${to} for x86-64 Windows. Keep labels, comments ` +
      `and behaviour; translate directives and data definitions too. Reply with the converted code only, then a ` +
      `short list of anything that has no direct equivalent.\n\n${fence(s.lang, s.text)}`,
  );
}

async function installClaude(): Promise<void> {
  const { createTerminal } = await import('../terminal/terminals.ts');
  await createTerminal({
    program: {
      path: 'powershell.exe',
      // Anthropic's official installer for Windows.
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'],
      cwd: cwd(),
      env: {},
      title: tr('Install Claude Code'),
    },
  });
  layoutActions.reveal('terminal');
  notify({
    message: tr('Installing Claude Code'),
    detail: tr('When it finishes, run "Claude: Sign In" to log in to your Claude account.'),
    severity: 'info',
  });
}

async function signIn(): Promise<void> {
  const st = await claudeApi.status();
  if (!st.found || !st.path) {
    notify({
      message: tr('Claude Code is not installed'),
      detail: tr('Run "Claude: Install Claude Code" first.'),
      severity: 'warning',
    });
    return;
  }
  const { createTerminal } = await import('../terminal/terminals.ts');
  // Claude Code's own interactive sign-in; Opcode never handles credentials.
  await createTerminal({ program: { path: st.path, args: [], cwd: cwd(), env: {}, title: tr('Claude Code') } });
  layoutActions.reveal('terminal');
  notify({
    message: tr('Sign in in the terminal'),
    detail: tr('Type /login if Claude Code does not ask you.'),
    severity: 'info',
  });
}

const guard = (f: () => Promise<unknown>) => async () => {
  try {
    await f();
  } catch (e) {
    notify({ message: e instanceof Error ? e.message : String(e), severity: 'info' });
  }
};

export const claudeCommands: UiCommand[] = [
  { id: 'claude.show', title: 'Show Claude', category: 'Claude', handler: () => layoutActions.reveal('claude') },
  {
    id: 'claude.newChat',
    title: 'New Chat',
    category: 'Claude',
    handler: guard(async () => {
      const q = await showInputBox({ prompt: tr('Ask Claude') });
      if (q?.trim()) await chat(q.trim().slice(0, 40), q.trim());
    }),
  },
  {
    id: 'claude.newPlugin',
    title: 'New Plugin with Claude',
    category: 'Claude',
    handler: () => layoutActions.reveal('new-plugin'),
  },
  {
    id: 'claude.askSelection',
    title: 'Ask Claude about This Selection',
    category: 'Claude',
    handler: guard(askSelection),
  },
  {
    id: 'claude.askError',
    title: 'Ask Claude about This Compiler Error',
    category: 'Claude',
    handler: guard(askError),
  },
  {
    id: 'claude.askCrash',
    title: 'Ask Claude about This Crash (registers + disassembly)',
    category: 'Claude',
    handler: guard(askCrash),
  },
  {
    id: 'claude.explainInstructions',
    title: 'Explain This Instruction Sequence',
    category: 'Claude',
    handler: guard(explainInstructions),
  },
  {
    id: 'claude.convertAsm',
    title: 'Convert This NASM Code to GAS (or Back)',
    category: 'Claude',
    handler: guard(convertAsm),
  },
  { id: 'claude.install', title: 'Install Claude Code', category: 'Claude', handler: guard(installClaude) },
  { id: 'claude.signIn', title: 'Sign In to Claude Code', category: 'Claude', handler: guard(signIn) },
];
