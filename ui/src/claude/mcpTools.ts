/**
 * Opcode's MCP tools (spec section 10), answered by the UI. Tools that
 * change something ask the user in the session's transcript, unless the
 * user granted that tool for the session. Claude Code's own permission
 * prompts arrive as the `approve` tool.
 */
import { commandList, execute } from '../core/commands.ts';
import { ipc } from '../core/ipc.ts';
import { log } from '../core/log.ts';
import { allDocs, isDirty } from '../editor/documents.ts';
import { activeDocument } from '../plugins/bridge.ts';
import { debugState, pluginHost, pluginViews } from '../plugins/host.ts';
import { problems } from '../problems/problems.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { claudeApi, type McpCall } from './api.ts';
import { push, requestApproval, session } from './session.ts';

type Args = Record<string, unknown>;

function str(a: Args, k: string): string {
  const v = a[k];
  if (typeof v !== 'string' || !v) throw new Error(`argument '${k}' is required`);
  return v;
}

/** Check that a module parses (and its top level runs) in a scratch worker. */
async function moduleLoads(source: string): Promise<string | null> {
  const code = `self.onmessage = async (e) => { try { await import(e.data); postMessage(null); } catch (err) { postMessage(String(err && err.stack || err)); } };`;
  const workerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const modUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const w = new Worker(workerUrl, { type: 'module' });
  try {
    return await new Promise<string | null>((resolve) => {
      const t = setTimeout(() => resolve('loading the module timed out (top-level code ran too long)'), 5000);
      w.onmessage = (e) => {
        clearTimeout(t);
        resolve(e.data as string | null);
      };
      w.onerror = (e) => {
        clearTimeout(t);
        resolve(e.message || 'the module failed to load');
      };
      w.postMessage(modUrl);
    });
  } finally {
    w.terminate();
    URL.revokeObjectURL(workerUrl);
    URL.revokeObjectURL(modUrl);
  }
}

async function validate(id: string): Promise<{ ok: boolean; errors: string[]; warnings: string[] }> {
  const v = await ipc.pluginDevValidate(id);
  const files = await ipc.pluginDevFiles(id);
  const manifest = files.files.find((f) => f.path === 'plugin.json');
  try {
    const main = manifest ? (JSON.parse(manifest.text) as { main?: string }).main : undefined;
    if (main) {
      const src = files.files.find((f) => f.path === main.replace(/^\.\//, ''));
      if (!src) v.errors.push(`main '${main}' not found`);
      else {
        const err = await moduleLoads(src.text);
        if (err) v.errors.push(`${main}: ${err}`);
        else if (!/export\s+(async\s+)?function\s+activate|export\s*\{[^}]*activate/.test(src.text))
          v.errors.push(`${main} does not export activate()`);
      }
    }
  } catch (e) {
    v.errors.push(`plugin.json: ${e}`);
  }
  return { ...v, ok: v.errors.length === 0 };
}

async function waitFor(cond: () => boolean, ms: number): Promise<boolean> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
}

/** Load (or re-load) a dev plugin: rescan, approval if needed, activate. */
async function load(sessionId: string, id: string): Promise<unknown> {
  const v = await validate(id);
  if (!v.ok) return { status: 'invalid', errors: v.errors, warnings: v.warnings };
  if (pluginHost.list().some((p) => p.manifest.id === id)) await pluginHost.deactivate(id);
  await ipc.pluginsRescan();
  if (!(await waitFor(() => pluginHost.list().some((p) => p.manifest.id === id), 5000)))
    return { status: 'not-found', errors: [`the IDE did not find plugin '${id}' after a rescan`] };
  if (pluginViews[id]?.status === 'needs-approval') {
    const p = pluginHost.list().find((x) => x.manifest.id === id);
    push(sessionId, {
      kind: 'note',
      text: `${id} asks for ${p?.manifest.permissions.join(', ')}. Approve it in the Plugins panel to continue.`,
    });
    layoutActions.reveal('plugins');
    if (!(await pluginHost.waitForApproval(id)))
      return { status: 'needs-approval', errors: ['the user did not approve the requested permissions'] };
  }
  const static_ = pluginViews[id]?.status === 'static';
  let error: string | null = null;
  if (!static_)
    await pluginHost.activate(id).catch((e) => {
      error = e instanceof Error ? e.message : String(e);
    });
  return {
    status: pluginViews[id]?.status,
    error,
    warnings: v.warnings,
    commands: pluginViews[id]?.commands ?? [],
    log: pluginHost.logs(id, 40),
  };
}

async function run(c: McpCall): Promise<unknown> {
  const a = c.args ?? {};
  switch (c.tool) {
    case 'list_commands':
      return commandList().map((x) => ({
        id: x.id,
        title: x.title,
        category: x.category,
        owner: x.owner.kind === 'plugin' ? x.owner.plugin : x.owner.kind,
      }));
    case 'run_command':
      return (await execute(str(a, 'id'), a.args ?? null)) ?? null;
    case 'get_diagnostics': {
      const only = typeof a.path === 'string' ? a.path.toLowerCase() : null;
      return Object.values(problems)
        .filter((f) => !only || f.path.toLowerCase() === only)
        .flatMap((f) =>
          Object.entries(f.byOwner).flatMap(([owner, list]) => list.map((p) => ({ path: f.path, owner, ...p }))),
        );
    }
    case 'get_build_log': {
      const { build } = await import('../build/build.ts');
      const n = typeof a.lines === 'number' ? a.lines : 200;
      return {
        running: !!build.running,
        last: build.last
          ? {
              ok: build.last.ok,
              errors: build.last.errors,
              warnings: build.last.warnings,
              durationMs: build.last.durationMs,
              message: build.last.message,
            }
          : null,
        sections: build.sections.map((s) => ({
          name: s.name,
          errors: s.errors,
          warnings: s.warnings,
          lines: s.lines.slice(-n).map((l) => l.text),
        })),
      };
    }
    case 'read_open_editors': {
      const active = activeDocument();
      return {
        editors: allDocs().map((d) => ({
          path: d.path,
          languageId: d.model.getLanguageId(),
          unsaved: isDirty(d.path),
          active: d.path === active?.path,
        })),
        active: active
          ? { path: active.path, languageId: active.languageId, text: active.text.slice(0, 200_000) }
          : null,
      };
    }
    case 'get_selection': {
      const d = activeDocument();
      return d ? { path: d.path, languageId: d.languageId, selection: d.selection, text: d.selectedText } : null;
    }
    case 'get_debug_state':
      return debugState();
    case 'plugin_scaffold':
      return ipc.pluginDevScaffold({ name: str(a, 'name'), description: String(a.description ?? '') });
    case 'plugin_validate':
      return validate(str(a, 'id'));
    case 'plugin_load':
    case 'plugin_reload':
      return load(c.session, str(a, 'id'));
    case 'plugin_unload':
      await pluginHost.deactivate(str(a, 'id'));
      return { status: pluginViews[str(a, 'id')]?.status };
    case 'plugin_logs':
      return pluginHost.logs(str(a, 'id'), typeof a.lines === 'number' ? a.lines : 200).join('\n') || '(no log lines)';
    case 'run_plugin_tests': {
      const results = await pluginHost.runTests(str(a, 'id'));
      return { passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
    }
    default:
      throw new Error(`unknown tool ${c.tool}`);
  }
}

async function handle(c: McpCall): Promise<void> {
  try {
    if (c.tool === 'approve') {
      // Claude Code's permission prompt for its own tools (Write, Bash, ...).
      const tool = String(c.args.tool_name ?? '?');
      const ok = session(c.session) ? await requestApproval(c.session, c.callId, tool, c.args.input) : false;
      const answer = ok
        ? { behavior: 'allow', updatedInput: c.args.input ?? {} }
        : { behavior: 'deny', message: 'The user declined this in Opcode.' };
      await claudeApi.mcpReply(c.callId, true, JSON.stringify(answer));
      return;
    }
    if (c.mutating) {
      const key = `mcp__opcode__${c.tool}`;
      const ok = session(c.session) ? await requestApproval(c.session, c.callId, key, c.args) : false;
      if (!ok) {
        await claudeApi.mcpReply(c.callId, false, `The user declined ${c.tool}.`);
        return;
      }
    }
    const value = await run(c);
    await claudeApi.mcpReply(
      c.callId,
      true,
      typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 1),
    );
  } catch (e) {
    log.warn(`MCP ${c.tool}: ${e}`);
    await claudeApi.mcpReply(c.callId, false, e instanceof Error ? e.message : String(e)).catch(() => {});
  }
}

let listening = false;

export async function initMcpTools(): Promise<void> {
  if (listening) return;
  listening = true;
  await claudeApi.onMcpCall((c) => void handle(c));
}
