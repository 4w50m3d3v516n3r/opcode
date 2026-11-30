// M6 acceptance with the REAL Claude Code (spec section 10): "the build me a
// plugin flow succeeds end-to-end for all three test plugins". Opt-in: it uses
// the developer's own Claude Code sign-in and usage.
//
//   set OPCODE_E2E_REAL_CLAUDE=1 && node --test m6-real.test.mjs
//
// Each run drives the real UI: New Plugin with Claude → Claude Code builds
// the plugin in plugins-dev, validates and loads it through Opcode's MCP
// tools → the plugin is active and its tests pass → Keep. Claude's requests
// for read/edit tools are allowed; anything else (Bash, web) is denied, so
// nothing runs on the machine without review. The generated plugin's own
// permission request is approved. Transcripts are saved to
// target/m6-real/<plugin>.txt for review.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launch, waitUntil, writeSettings } from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '..', '..', 'target', 'm6-real');
const REAL = !!process.env.OPCODE_E2E_REAL_CLAUDE;
const SAFE_TOOLS = /^(Read|Write|Edit|MultiEdit|Glob|Grep|LS|TodoWrite|NotebookRead)$/;

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
const text = (d, sel) => d.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), sel);
const attr = (d, sel, name) => d.execute((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name);
const setInput = (d, sel, value) =>
  d.execute(
    (s, v) => {
      const el = document.querySelector(s);
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
    sel,
    value,
  );

/** Answer approvals until the session is idle. */
async function supervise(d, id, timeoutMs) {
  const t0 = Date.now();
  let allowed = 0;
  let denied = 0;
  for (;;) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out after ${timeoutMs / 60000} min`);
    // Claude Code's own permission prompts, in the transcript.
    const pending = await d.execute(() =>
      [...document.querySelectorAll('.cl-approval[data-state="pending"]')].map((e) => e.getAttribute('data-approval')),
    );
    for (const tool of pending) {
      const ok = SAFE_TOOLS.test(tool) || tool.startsWith('mcp__opcode__');
      await d.execute(
        (t, a) =>
          document
            .querySelector(`.cl-approval[data-state="pending"][data-approval="${t}"] [data-action="${a}"]`)
            ?.click(),
        tool,
        ok ? 'allow-session' : 'deny',
      );
      if (ok) allowed++;
      else denied++;
    }
    // The generated plugin's permissions, in the Plugins panel.
    await d.execute((p) => document.querySelector(`[data-approval="${p}"] [data-action="approve"]`)?.click(), id);
    const status = await attr(d, '[data-session-status]', 'data-session-status');
    if (status === 'idle' || status === 'ended' || status === 'failed') return { status, allowed, denied };
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const CASES = [
  {
    id: 'cc-sheet',
    prompt:
      "Show a live x64 calling-convention cheat-sheet panel that highlights the current function's register usage",
  },
  {
    id: 'lang-6502',
    prompt: 'Add a 6502 assembler language mode with ca65/ACME syntax highlighting and a build task that runs cc65',
  },
  { id: 'pe-imports', prompt: 'A panel that shows the PE imports of the current build output' },
];

describe('M6 with the real Claude Code', {
  skip: !REAL && 'set OPCODE_E2E_REAL_CLAUDE=1 to run (uses your Claude Code)',
}, () => {
  let app;
  let d;

  before(async () => {
    mkdirSync(OUT, { recursive: true });
    app = await launch((h) => writeSettings(h, { 'toolchains.showSetupOnStartup': false }));
    d = app.driver;
    const st = await ipc(d, 'claude_status', {});
    assert.ok(st.found, 'Claude Code is not installed');
    assert.deepEqual(st.missingFlags, []);
  });
  after(async () => {
    await app?.close();
  });

  for (const c of CASES) {
    it(`builds "${c.prompt}"`, { timeout: 30 * 60_000 }, async () => {
      await d.run('claude.newPlugin');
      await d.waitFor('[data-field="plugin-prompt"]', { timeout: 10000 });
      // The dialog is a lazily loaded panel: let it settle, and check the fields took the values.
      await new Promise((r) => setTimeout(r, 300));
      for (let attempt = 0; attempt < 5; attempt++) {
        await setInput(d, '[data-field="plugin-prompt"]', c.prompt);
        await setInput(d, '[data-field="plugin-name"]', c.id);
        if ((await d.execute(() => document.querySelector('[data-field="plugin-name"]')?.value)) === c.id) break;
        await new Promise((r) => setTimeout(r, 300));
      }
      await d.execute(() => document.querySelector('[data-action="start-plugin"]')?.click());
      // Wait for THIS plugin's session (the panel makes the newest session active).
      await waitUntil(
        async () =>
          (await d.execute(() => {
            const sel = document.querySelector('.cl-sessions');
            return sel ? sel.options[sel.selectedIndex]?.textContent : null;
          })) === `Plugin: ${c.id}`,
        {
          timeout: 30000,
          message: `the session for ${c.id} did not start: ${await text(d, '.new-plugin [data-error]')}`,
        },
      );
      await d.waitFor('[data-transcript]', { timeout: 30000 });
      const t0 = Date.now();
      const r = await supervise(d, c.id, 25 * 60_000);
      const transcript = await text(d, '[data-transcript]');
      writeFileSync(join(OUT, `${c.id}.txt`), transcript);
      const minutes = ((Date.now() - t0) / 60000).toFixed(1);
      const cost = await text(d, '.cl-head');
      console.log(`${c.id}: ${r.status} in ${minutes} min, ${r.allowed} allowed, ${r.denied} denied; ${cost}`);
      assert.equal(r.status, 'idle', transcript.slice(-2000));
      // Claude used the MCP loop.
      for (const t of ['plugin_validate', 'plugin_load'])
        assert.ok(transcript.includes(`opcode: ${t}`), `${c.id} never called ${t}`);
      // The plugin is valid and runs.
      const v = await ipc(d, 'plugin_dev_validate', { id: c.id });
      assert.equal(v.ok, true, JSON.stringify(v));
      await d.run('workbench.showPlugins');
      await waitUntil(
        async () => ['active', 'static'].includes(await attr(d, `[data-plugin="${c.id}"]`, 'data-status')),
        {
          timeout: 15000,
          message: `${c.id} is ${await attr(d, `[data-plugin="${c.id}"]`, 'data-status')}`,
        },
      );
      const tests = await d.run('plugins.runTests', { plugin: c.id }).catch(() => []);
      writeFileSync(join(OUT, `${c.id}.tests.json`), JSON.stringify(tests, null, 2));
      assert.ok(
        tests.every((x) => x.ok),
        JSON.stringify(tests),
      );
      // Keep it.
      await d.run('claude.show');
      await d.execute(() => document.querySelector('[data-action="keep"]')?.click());
      await waitUntil(() => existsSync(join(app.home, 'plugins', c.id, 'plugin.json')), {
        timeout: 15000,
        message: 'Keep did not install the plugin',
      });
      const manifest = JSON.parse(readFileSync(join(app.home, 'plugins', c.id, 'plugin.json'), 'utf8'));
      cpSync(join(app.home, 'plugins', c.id), join(OUT, c.id), { recursive: true });
      console.log(
        `${c.id}: kept; contributes ${Object.keys(manifest.contributes ?? {}).join(', ')}; permissions ${manifest.permissions?.join(', ') || 'none'}; ${tests.length} test(s)`,
      );
    });
  }
});
