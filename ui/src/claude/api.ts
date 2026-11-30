/** Claude Code sessions and the IDE's MCP server (ADR-004). */
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';

export interface ClaudeStatus {
  found: boolean;
  path?: string;
  version?: string;
  missingFlags?: string[];
}

export interface StartArgs {
  sessionId: string;
  cwd: string;
  prompt: string;
  permissionMode?: 'default' | 'acceptEdits' | 'plan';
  systemPrompt?: string;
  resume?: string;
  addDirs?: string[];
}

export interface McpCall {
  callId: number;
  session: string;
  tool: string;
  args: Record<string, unknown>;
  mutating: boolean;
}

export const claudeApi = {
  status: () => invoke<ClaudeStatus>('claude_status'),
  start: (args: StartArgs) => invoke<{ pid: number }>('claude_start', { args }),
  send: (sessionId: string, text: string) => invoke<void>('claude_send', { sessionId, text }),
  stop: (sessionId: string) => invoke<void>('claude_stop', { sessionId }),
  onEvent: (cb: (sessionId: string, event: Record<string, unknown>) => void): Promise<UnlistenFn> =>
    listen<{ sessionId: string; event: Record<string, unknown> }>('claude://event', (e) =>
      cb(e.payload.sessionId, e.payload.event),
    ),
  mcpReply: (callId: number, ok: boolean, value: unknown) => invoke<void>('mcp_reply', { callId, ok, value }),
  onMcpCall: (cb: (c: McpCall) => void): Promise<UnlistenFn> => listen<McpCall>('mcp://call', (e) => cb(e.payload)),
};
