/**
 * Claude sessions in the UI: the transcript built from Claude Code's
 * stream-json events, approvals (Claude Code's permission prompts and
 * Opcode's mutating MCP tools), and per-session grants.
 */

import { createStore, produce } from 'solid-js/store';
import { log } from '../core/log.ts';
import { notify } from '../core/notifications.ts';
import { tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { claudeApi, type StartArgs } from './api.ts';

export type Entry =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: unknown;
      result?: string;
      isError?: boolean;
    }
  | { kind: 'note'; text: string; tone?: 'info' | 'error' | 'success' }
  | {
      kind: 'approval';
      callId: number;
      tool: string;
      input: unknown;
      state: 'pending' | 'allowed' | 'denied';
    };

export interface Session {
  id: string;
  title: string;
  kind: 'chat' | 'plugin';
  /** Plugin sessions: the plugin id (its plugins-dev folder). */
  plugin?: string;
  cwd: string;
  status: 'starting' | 'working' | 'idle' | 'ended' | 'failed';
  entries: Entry[];
  /** Text streaming in for the current assistant message. */
  partial: string;
  /** Claude Code's session id (for resuming). */
  claudeSession?: string;
  model?: string;
  costUsd: number;
  /** Tools the user allowed for the rest of this session (`Write`, `mcp__opcode__plugin_load`, ...). */
  granted: string[];
  stderr: string[];
  /** Plugin sessions end with Keep, Revise or Discard. */
  outcome?: 'kept' | 'discarded';
}

interface State {
  sessions: Session[];
  active: string | null;
}

const [state, setState] = createStore<State>({ sessions: [], active: null });
export const claude = state;

/** Approval decisions waiting for the user, by MCP call id. */
const deciders = new Map<number, (decision: 'allow' | 'allow-session' | 'deny') => void>();

let nextSession = 1;

function idx(id: string): number {
  return state.sessions.findIndex((s) => s.id === id);
}

export function session(id: string | null): Session | undefined {
  return state.sessions.find((s) => s.id === id);
}

export function setActive(id: string): void {
  setState('active', id);
}

export function push(id: string, e: Entry): void {
  const i = idx(id);
  if (i < 0) return;
  setState('sessions', i, 'entries', (list) => [...list, e]);
}

function patch(id: string, p: Partial<Session>): void {
  const i = idx(id);
  if (i >= 0) setState('sessions', i, p);
}

export async function startSession(opts: {
  title: string;
  kind: 'chat' | 'plugin';
  plugin?: string;
  cwd: string;
  prompt: string;
  displayPrompt?: string;
  permissionMode?: StartArgs['permissionMode'];
  systemPrompt?: string;
  granted?: string[];
  addDirs?: string[];
}): Promise<string> {
  const id = `s${Date.now().toString(36)}${nextSession++}`;
  setState(
    produce((s) => {
      s.sessions.push({
        id,
        title: opts.title,
        kind: opts.kind,
        plugin: opts.plugin,
        cwd: opts.cwd,
        status: 'starting',
        entries: [{ kind: 'user', text: opts.displayPrompt ?? opts.prompt }],
        partial: '',
        costUsd: 0,
        granted: opts.granted ?? [],
        stderr: [],
      });
      s.active = id;
    }),
  );
  layoutActions.reveal('claude');
  try {
    await claudeApi.start({
      sessionId: id,
      cwd: opts.cwd,
      prompt: opts.prompt,
      permissionMode: opts.permissionMode,
      systemPrompt: opts.systemPrompt,
      addDirs: opts.addDirs,
    });
    patch(id, { status: 'working' });
  } catch (e) {
    patch(id, { status: 'failed' });
    push(id, { kind: 'note', text: tr('Could not start Claude Code: {0}', String(e)), tone: 'error' });
  }
  return id;
}

export async function send(id: string, text: string): Promise<void> {
  const s = session(id);
  if (!s) return;
  if (s.status === 'ended' || s.status === 'failed') {
    push(id, { kind: 'note', text: tr('This session has ended. Start a new one.'), tone: 'error' });
    return;
  }
  push(id, { kind: 'user', text });
  patch(id, { status: 'working' });
  try {
    await claudeApi.send(id, text);
  } catch (e) {
    push(id, { kind: 'note', text: String(e), tone: 'error' });
  }
}

export async function stop(id: string): Promise<void> {
  await claudeApi.stop(id).catch(() => {});
}

/** Stop a session and wait until its process has exited (it holds its working folder). */
export async function stopAndWait(id: string, timeoutMs = 10_000): Promise<void> {
  await stop(id);
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const st = session(id)?.status;
    if (!st || st === 'ended' || st === 'failed') return;
    await new Promise((r) => setTimeout(r, 100));
  }
}

export function grant(id: string, tool: string): void {
  const i = idx(id);
  if (i >= 0 && !state.sessions[i]?.granted.includes(tool)) setState('sessions', i, 'granted', (g) => [...g, tool]);
}

/** Ask the user (in the session's transcript) whether `tool` may run. */
export function requestApproval(sessionId: string, callId: number, tool: string, input: unknown): Promise<boolean> {
  const s = session(sessionId);
  if (!s) return Promise.resolve(false);
  if (s.granted.includes(tool)) return Promise.resolve(true);
  push(sessionId, { kind: 'approval', callId, tool, input, state: 'pending' });
  layoutActions.reveal('claude');
  setActive(sessionId);
  return new Promise((resolve) => {
    deciders.set(callId, (d) => {
      deciders.delete(callId);
      if (d === 'allow-session') grant(sessionId, tool);
      const i = idx(sessionId);
      if (i >= 0)
        setState('sessions', i, 'entries', (e) => e.kind === 'approval' && e.callId === callId, {
          state: d === 'deny' ? 'denied' : 'allowed',
        } as never);
      resolve(d !== 'deny');
    });
  });
}

export function decide(callId: number, d: 'allow' | 'allow-session' | 'deny'): void {
  deciders.get(callId)?.(d);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((c) => (typeof c === 'object' && c && 'text' in c ? String((c as { text: unknown }).text) : ''))
      .join('\n');
  return JSON.stringify(content);
}

/** One stream-json event from Claude Code. Unknown events are ignored. */
export function onEvent(id: string, ev: Record<string, unknown>): void {
  const i = idx(id);
  if (i < 0) return;
  switch (ev.type) {
    case 'system':
      if (ev.subtype === 'init') {
        const servers = (ev.mcp_servers as { name: string; status: string }[] | undefined) ?? [];
        const opcode = servers.find((m) => m.name === 'opcode');
        patch(id, { claudeSession: ev.session_id as string, model: ev.model as string });
        if (opcode && opcode.status !== 'connected')
          push(id, { kind: 'note', text: tr("Opcode's MCP server: {0}", opcode.status), tone: 'error' });
      }
      return;
    case 'stream_event': {
      const e = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text)
        setState('sessions', i, 'partial', (p) => p + e.delta?.text);
      return;
    }
    case 'assistant': {
      const content = ((ev.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
      setState('sessions', i, 'partial', '');
      for (const c of content) {
        if (c.type === 'text' && String(c.text ?? '').trim()) push(id, { kind: 'assistant', text: String(c.text) });
        else if (c.type === 'tool_use')
          push(id, { kind: 'tool', id: String(c.id), name: String(c.name), input: c.input });
      }
      return;
    }
    case 'user': {
      const content = ((ev.message as { content?: unknown[] } | undefined)?.content ?? []) as Record<string, unknown>[];
      for (const c of content) {
        if (c.type !== 'tool_result') continue;
        setState('sessions', i, 'entries', (e) => e.kind === 'tool' && e.id === c.tool_use_id, {
          result: textOf(c.content).slice(0, 20_000),
          isError: c.is_error === true,
        } as never);
      }
      return;
    }
    case 'result': {
      const cost = typeof ev.total_cost_usd === 'number' ? ev.total_cost_usd : 0;
      patch(id, { status: 'idle', partial: '', costUsd: cost });
      if (ev.is_error)
        push(id, { kind: 'note', text: tr('Claude stopped: {0}', String(ev.result ?? ev.subtype)), tone: 'error' });
      return;
    }
    case 'opcode_stderr': {
      const line = String(ev.text ?? '');
      setState('sessions', i, 'stderr', (l) => [...l.slice(-50), line]);
      log.warn(`claude: ${line}`);
      return;
    }
    case 'opcode_exit': {
      const s = state.sessions[i];
      const code = ev.code as number | null;
      patch(id, { status: code === 0 || s?.status === 'idle' ? 'ended' : 'failed', partial: '' });
      if (code !== 0 && s && s.status !== 'idle') {
        const tail = s.stderr.slice(-5).join('\n');
        push(id, {
          kind: 'note',
          text: `${tr('Claude Code exited (code {0}).', code)}${tail ? `\n${tail}` : ''}`,
          tone: 'error',
        });
        if (/log ?in|login|auth|api key/i.test(tail))
          notify({
            message: tr('Claude Code needs you to sign in'),
            detail: tr('Run "Claude: Sign In" and follow Claude Code\'s instructions.'),
            severity: 'warning',
          });
      }
      return;
    }
  }
}

export function setOutcome(id: string, outcome: 'kept' | 'discarded'): void {
  patch(id, { outcome });
}
