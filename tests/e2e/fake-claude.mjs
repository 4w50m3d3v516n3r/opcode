// A scripted stand-in for Claude Code's headless mode (`claude -p
// --input-format stream-json --output-format stream-json ...`), for E2E
// tests of Opcode's Claude panel, MCP server and "build me a plugin" flow.
// It speaks the same stream-json protocol, starts the MCP server from
// --mcp-config exactly like Claude Code, and calls Opcode's tools. What it
// "writes" comes from fixtures/fake-claude/<scenario>/.
//
// Scenarios (chosen from the first prompt):
//   "PE imports"          → fixtures/pe-imports
//   "calling-convention"  → fixtures/cc-cheatsheet
//   "6502"                → fixtures/lang-6502
//   "broken"              → a syntax error first, fixed after plugin_validate
//                           reports it; also asks to run `npm install` (approve tool)
//   anything else         → a chat reply quoting the prompt
// Later messages containing "revise" change the plugin and reload it.
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);

if (argv.includes('--version')) {
  console.log('9.9.9 (Fake Claude Code for Opcode E2E)');
  process.exit(0);
}
if (argv.includes('--help')) {
  console.log(
    '--print --input-format --output-format --include-partial-messages --mcp-config --strict-mcp-config ' +
      '--permission-prompt-tool --append-system-prompt --permission-mode --resume --session-id --verbose',
  );
  process.exit(0);
}

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sessionId = `fake-${process.pid}`;
let toolSeq = 1;

// ---- MCP client ----
const cfgPath = argv[argv.indexOf('--mcp-config') + 1];
const server = JSON.parse(readFileSync(cfgPath, 'utf8')).mcpServers.opcode;
const mcp = spawn(server.command, server.args, { stdio: ['pipe', 'pipe', 'inherit'] });
let nextId = 1;
const waiting = new Map();
createInterface({ input: mcp.stdout }).on('line', (l) => {
  let m;
  try {
    m = JSON.parse(l);
  } catch {
    return;
  }
  const w = waiting.get(m.id);
  if (w) {
    waiting.delete(m.id);
    w(m);
  }
});
function rpc(method, params) {
  const id = nextId++;
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  return new Promise((resolve) => waiting.set(id, resolve));
}

/** Call an Opcode tool, reporting it like Claude Code does (tool_use + tool_result). */
async function tool(name, args) {
  const id = `toolu_${toolSeq++}`;
  out({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: `mcp__opcode__${name}`, input: args }] },
  });
  const r = await rpc('tools/call', { name, arguments: args });
  const text = r.result?.content?.[0]?.text ?? r.error?.message ?? '';
  const isError = !!(r.error || r.result?.isError);
  out({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: isError }] },
  });
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { isError, text, value: parsed };
}

/** A built-in tool (Write): report it, and do it. */
function write(path, content) {
  const id = `toolu_${toolSeq++}`;
  out({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Write', input: { file_path: path } }] },
  });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  out({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Wrote ${path}` }] },
  });
}

function say(text) {
  // Partial messages first (--include-partial-messages), then the whole message.
  for (const chunk of text.match(/.{1,24}/gs) ?? [])
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: chunk } } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
}

function done(summary) {
  out({ type: 'result', subtype: 'success', is_error: false, result: summary, total_cost_usd: 0.0123, num_turns: 3 });
}

function copyScenario(name, id) {
  const from = join(HERE, 'fixtures', 'fake-claude', name);
  const walk = (dir) =>
    readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  for (const f of walk(from)) {
    const rel = f.slice(from.length + 1);
    write(join(process.cwd(), rel), readFileSync(f, 'utf8').replaceAll('{{id}}', id));
  }
}

async function buildPlugin(scenario, id) {
  say(`I'll read CLAUDE.md and the reference plugins, then build "${id}".`);
  if (scenario === 'broken') {
    write(join(process.cwd(), 'extension.js'), 'export function activate(api, ctx) {\n  api.log.info("hi"\n}\n');
    let v = await tool('plugin_validate', { id });
    if (v.value?.ok) throw new Error('the broken plugin validated');
    say(`plugin_validate found: ${(v.value?.errors ?? []).join('; ')}. Fixing the syntax error.`);
    // Ask for something the user should be able to refuse.
    const ask = await rpc('tools/call', {
      name: 'approve',
      arguments: { tool_name: 'Bash', input: { command: 'npm install left-pad' }, tool_use_id: 'toolu_bash' },
    });
    const decision = JSON.parse(ask.result?.content?.[0]?.text ?? '{}');
    say(decision.behavior === 'deny' ? 'You declined npm install; no packages needed anyway.' : 'npm install allowed.');
    write(
      join(process.cwd(), 'extension.js'),
      `export function activate(api, ctx) {\n  ctx.subscriptions.push(api.commands.registerCommand('${id}.hello', () => api.ui.showNotification({ message: 'fixed' })));\n}\n`,
    );
    v = await tool('plugin_validate', { id });
    if (!v.value?.ok) throw new Error(`still invalid: ${v.text}`);
  } else {
    copyScenario(scenario, id);
    const v = await tool('plugin_validate', { id });
    if (!v.value?.ok) {
      say(`Validation failed: ${v.text}`);
      return done('validation failed');
    }
  }
  const loaded = await tool('plugin_load', { id });
  const status = loaded.value?.status;
  await tool('plugin_logs', { id, lines: 50 });
  const tests = await tool('run_plugin_tests', { id });
  say(
    `Done: ${id} is ${status}; ${tests.value?.passed ?? 0} test(s) passed, ${tests.value?.failed ?? 0} failed. ` +
      'Open its panel or run its command to try it.',
  );
  done(`${id}: ${status}`);
}

async function revise(id) {
  const manifest = join(process.cwd(), 'plugin.json');
  const m = JSON.parse(readFileSync(manifest, 'utf8'));
  m.name = `${m.name} (revised)`;
  m.version = '0.1.1';
  write(manifest, `${JSON.stringify(m, null, 2)}\n`);
  const r = await tool('plugin_reload', { id });
  say(`Revised: renamed to "${m.name}" and reloaded (${r.value?.status}).`);
  done('revised');
}

// ---- main ----
await rpc('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'fake-claude', version: '9.9.9' },
});
mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
const tools = (await rpc('tools/list', {})).result?.tools ?? [];
out({
  type: 'system',
  subtype: 'init',
  session_id: sessionId,
  model: 'fake-model',
  cwd: process.cwd(),
  tools: tools.map((t) => `mcp__opcode__${t.name}`),
  mcp_servers: [{ name: 'opcode', status: tools.length ? 'connected' : 'failed' }],
});

let pluginId = null;
const queue = [];
let busy = false;
async function handle(text) {
  try {
    if (pluginId && /revise/i.test(text)) return await revise(pluginId);
    const idMatch = /\(id "([a-z0-9-]+)"\)/.exec(text);
    if (idMatch) {
      pluginId = idMatch[1];
      const scenario = /PE imports/i.test(text)
        ? 'pe-imports'
        : /calling-convention/i.test(text)
          ? 'cc-cheatsheet'
          : /6502/.test(text)
            ? 'lang-6502'
            : /broken/i.test(text)
              ? 'broken'
              : 'pe-imports';
      return await buildPlugin(scenario, pluginId);
    }
    if (/selection|instruction|compiler error|convert|^From /im.test(text)) {
      const sel = await tool('get_selection', {});
      say(`You asked about ${sel.value?.path ?? 'nothing'}: ${text.split('\n')[0].slice(0, 80)}`);
      return done('answered');
    }
    say(`You said: ${text.slice(0, 200)}`);
    done('answered');
  } catch (e) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: String(e) });
  }
}
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) await handle(queue.shift());
  busy = false;
}
const rl = createInterface({ input: process.stdin });
rl.on('line', (l) => {
  try {
    const m = JSON.parse(l);
    const text = (m.message?.content ?? []).map((c) => c.text ?? '').join('\n');
    queue.push(text);
    void pump();
  } catch {}
});
rl.on('close', async () => {
  while (busy) await new Promise((r) => setTimeout(r, 50));
  mcp.stdin.end();
  process.exit(0);
});
