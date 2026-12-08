// M6 acceptance (UI): plugin API v1 and the Plugin Manager (signed .opx
// install, permission approval, webview panels, deprecation warning,
// disable/enable, bisect), the IDE MCP server and the Claude panel, and the
// "build me a plugin" flow for the three test plugins of spec section 10:
// a calling-convention panel, a 6502 language with a cc65 build task, and a
// PE imports panel. Claude Code is replaced by tests/e2e/fake-claude.mjs,
// which speaks the same stream-json protocol and calls Opcode's real MCP
// tools (the real Claude Code run is in m6-real.test.mjs, opt-in).
// Failure paths: a package modified after signing, a broken plugin fixed
// after plugin_validate, a denied tool, Claude Code missing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { APP, Keys, launch, waitUntil, writeSettings } from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, 'fake-claude.mjs');
const MSYS2 = 'C:\\msys64';
const HAVE_GCC = existsSync(join(MSYS2, 'ucrt64', 'bin', 'gcc.exe'));
const CL65 = join(process.env.LOCALAPPDATA ?? '', 'Opcode', 'test-tools', 'cc65', 'bin', 'cl65.exe');

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
const text = (d, sel) => d.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), sel);
const exists = (d, sel) => d.execute((s) => !!document.querySelector(s), sel);
const attr = (d, sel, name) => d.execute((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name);
const click = (d, sel) =>
  d.execute((s) => {
    const el = document.querySelector(s);
    if (!el) throw new Error(`no ${s}`);
    el.click();
  }, sel);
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
const toasts = (d) => d.execute(() => [...document.querySelectorAll('.toast-body')].map((e) => e.textContent ?? ''));
const commandIds = async (d) => (await ipc(d, 'commands_list', {})).map((c) => c.id);
const statusOf = (d, id) => attr(d, `[data-plugin="${id}"]`, 'data-status');

function plugin(dir, manifest, files) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2));
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), t);
  }
}

/** Answer the palette (quick pick or input box) by typing. */
async function answer(d, typed) {
  const input = await d.waitFor('.palette-input', { timeout: 10000 });
  await input.type(typed);
  await new Promise((r) => setTimeout(r, 150));
  await input.type(Keys.Enter);
}

/** New Plugin with Claude: fill the dialog, start, wait for Claude's result. */
async function buildWithClaude(d, prompt, name) {
  await d.run('claude.newPlugin');
  await d.waitFor('[data-field="plugin-prompt"]', { timeout: 10000 });
  // The dialog is a lazily loaded panel: let it settle before filling it in.
  await new Promise((r) => setTimeout(r, 300));
  for (let attempt = 0; attempt < 3; attempt++) {
    await setInput(d, '[data-field="plugin-prompt"]', prompt);
    await setInput(d, '[data-field="plugin-name"]', name);
    if ((await d.execute(() => document.querySelector('[data-field="plugin-name"]')?.value)) === name) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  await click(d, '[data-action="start-plugin"]');
  await d.waitFor('[data-transcript]', { timeout: 15000 }).catch(async (e) => {
    const why = `${await text(d, '.new-plugin [data-error]')} (name field: "${await d.execute(() => document.querySelector('[data-field="plugin-name"]')?.value)}")`;
    throw new Error(`${e.message}; dialog: ${why}; toasts: ${(await toasts(d)).join(' | ')}`);
  });
}

async function waitIdle(d, timeout = 60000) {
  await waitUntil(async () => (await attr(d, '[data-session-status]', 'data-session-status')) === 'idle', {
    timeout,
    interval: 200,
    message: `the Claude session did not finish: ${await text(d, '[data-transcript]')}`,
  });
}

describe('M6 plugins & Claude', () => {
  let app;
  let d;
  let home;
  let work;

  before(async () => {
    app = await launch((h) => {
      mkdirSync(join(h, 'work'), { recursive: true });
      writeSettings(h, { 'claude.launcher': [process.execPath, FAKE], 'toolchains.showSetupOnStartup': false });
      // A plugin written for the deprecated API 0.2.
      plugin(
        join(h, 'plugins', 'old-api'),
        {
          id: 'old-api',
          name: 'Old API',
          version: '1.0.0',
          engine: '^0.2.0',
          contributes: { commands: [{ id: 'old-api.x', title: 'X' }] },
        },
        {},
      );
    });
    d = app.driver;
    home = app.home;
    work = join(home, 'work');
    if (HAVE_GCC) {
      const reports = await ipc(d, 'toolchains_detect', { hints: { includeX86: false, searchDefaults: true } });
      const env = reports.find(
        (r) => r.environment.root?.toLowerCase() === MSYS2.toLowerCase() && r.environment.subsystem === 'ucrt64',
      );
      if (env) await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [] } });
    }
  });
  after(async () => {
    await app?.close();
  });

  it('installs a signed .opx: trusted publisher, permission approval, process, storage and a webview panel', async () => {
    const dir = join(work, 'e2e-signed');
    plugin(
      dir,
      {
        id: 'e2e-signed',
        name: 'E2E Signed',
        version: '1.0.0',
        engine: '^1.0.0',
        main: 'main.js',
        activationEvents: ['onStartupFinished'],
        permissions: ['process:spawn'],
        contributes: {
          commands: [
            { id: 'e2e-signed.run', title: 'Run' },
            { id: 'e2e-signed.show', title: 'Show' },
          ],
          panels: [{ id: 'view', title: 'E2E View', zone: 'right', webview: 'view.html' }],
        },
      },
      {
        'main.js': `export function activate(api, ctx) {
  ctx.subscriptions.push(
    api.commands.registerCommand('e2e-signed.run', async () => {
      const r = await api.tasks.run({ program: 'cmd.exe', args: ['/d', '/c', 'echo opx-ok'] });
      await api.storage.set('last', r.stdout.trim());
      return { out: r.stdout.trim(), stored: await api.storage.get('last') };
    }),
    api.commands.registerCommand('e2e-signed.show', () => api.ui.revealPanel('view')),
    api.ui.onDidReceiveMessage('view', (m) => { if (m.type === 'ready') api.ui.postMessage('view', { type: 'hello', text: 'webview-ok' }); }),
  );
}
export const tests = { async 'runs'(api) { const r = await api.commands.executeCommand('e2e-signed.run'); if (r.out !== 'opx-ok') throw new Error(JSON.stringify(r)); } };
`,
        'view.html': `<!doctype html><html lang="en"><body><div id="t">waiting</div><div id="k"></div><script>
window.addEventListener('message', (e) => {
  if (e.data.type === 'hello') document.getElementById('t').textContent = e.data.text;
  if (e.data.type === 'opcode:theme') document.getElementById('k').textContent = 'theme:' + e.data.kind;
});
window.parent.postMessage({ type: 'ready' }, '*');
</script></body></html>`,
      },
    );
    const key = join(work, 'e2e.key');
    const pub = execFileSync(APP, ['--new-plugin-key', key]).toString().trim();
    assert.match(pub, /^[0-9a-f]{64}$/);
    await ipc(d, 'settings_set', { key: 'plugins.trustedPublishers', value: [pub] });
    const opx = join(work, 'e2e-signed-1.0.0.opx');
    execFileSync(APP, ['--pack-plugin', dir, opx, key, 'E2E Publisher']);
    const r = await ipc(d, 'plugins_install', { args: { path: opx } });
    assert.equal(r.signature.status, 'trusted');
    assert.equal(r.signature.publisher, 'E2E Publisher');

    await d.run('workbench.showPlugins');
    await waitUntil(async () => (await statusOf(d, 'e2e-signed')) === 'needs-approval', {
      timeout: 10000,
      message: 'no permission request',
    });
    assert.match(await text(d, '[data-approval="e2e-signed"]'), /process:spawn.*run programs/s);
    await click(d, '[data-approval="e2e-signed"] [data-action="approve"]');
    await waitUntil(async () => (await statusOf(d, 'e2e-signed')) === 'active', { timeout: 10000 });
    assert.deepEqual(await d.run('e2e-signed.run'), { out: 'opx-ok', stored: 'opx-ok' });
    // Self-tests run inside the IDE.
    const tests = await d.run('plugins.runTests', { plugin: 'e2e-signed' });
    assert.deepEqual(
      tests.map((t) => [t.name, t.ok]),
      [['runs', true]],
    );
    // Statistics in the Plugin Manager.
    await waitUntil(
      async () => /busy \d+ ms in \d+ calls/.test(await text(d, '[data-plugin="e2e-signed"] [data-stats]')),
      {
        timeout: 6000,
        message: 'no busy-time statistics',
      },
    );
    // The webview panel: a sandboxed iframe fed by the plugin.
    await d.run('e2e-signed.show');
    await d.waitFor('iframe[data-webview="e2e-signed:view"]', { timeout: 10000 });
    await d.switchToFrame('iframe[data-webview="e2e-signed:view"]');
    try {
      await waitUntil(async () => (await d.execute(() => document.getElementById('t')?.textContent)) === 'webview-ok', {
        timeout: 10000,
        message: 'the webview did not get the plugin message',
      });
      assert.equal(await d.execute(() => document.getElementById('k')?.textContent), 'theme:dark');
      // Sandboxed: no access to the IDE.
      assert.equal(
        await d.execute(() => {
          try {
            return String(window.parent.document.title);
          } catch {
            return 'blocked';
          }
        }),
        'blocked',
      );
    } finally {
      await d.switchToFrame(null);
    }
  });

  it('failure path: a package changed after signing is refused; an unsigned one asks first', async () => {
    const dir = join(work, 'e2e-signed');
    writeFileSync(join(dir, 'main.js'), 'export function activate() { /* changed */ }\n');
    const tampered = join(work, 'tampered.opx');
    execFileSync(APP, ['--pack-plugin', dir, tampered]); // keeps the old signature.json
    await assert.rejects(ipc(d, 'plugins_install', { args: { path: tampered } }), /modified after signing/);
    const plain = join(work, 'plain');
    plugin(
      plain,
      {
        id: 'e2e-plain',
        name: 'Plain',
        version: '1.0.0',
        engine: '^1.0.0',
        contributes: { commands: [{ id: 'e2e-plain.x', title: 'X' }] },
      },
      {},
    );
    const opx = join(work, 'plain.opx');
    execFileSync(APP, ['--pack-plugin', plain, opx]);
    const ask = await ipc(d, 'plugins_install', { args: { path: opx } });
    assert.equal(ask.needsConfirmation, 'unsigned');
    const ok = await ipc(d, 'plugins_install', { args: { path: opx, allowUnsigned: true } });
    assert.equal(ok.signature.status, 'unsigned');
    await waitUntil(async () => (await commandIds(d)).includes('e2e-plain.x'), { timeout: 10000 });
    await ipc(d, 'plugins_uninstall', { id: 'e2e-plain' });
    await waitUntil(async () => !(await commandIds(d)).includes('e2e-plain.x'), { timeout: 10000 });
  });

  it('Plugin Manager: deprecated API warning, disable/enable, bisect', async () => {
    await d.run('workbench.showPlugins');
    await waitUntil(async () => /deprecated plugin API 0\.2\.0/.test(await text(d, '[data-plugin="old-api"]')), {
      timeout: 10000,
      message: 'no deprecation warning',
    });
    await d.run('plugins.disable', { plugin: 'old-api' });
    await waitUntil(async () => (await statusOf(d, 'old-api')) === 'disabled', { timeout: 10000 });
    await d.run('plugins.enable', { plugin: 'old-api' });
    await waitUntil(async () => (await statusOf(d, 'old-api')) !== 'disabled', { timeout: 10000 });
    // Bisect over the third-party plugins with code (only e2e-signed here):
    // it is found without questions; decline disabling it.
    await d.fire('plugins.bisect');
    await answer(d, 'Cancel');
    await waitUntil(async () => (await toasts(d)).some((t) => t.includes("Bisect found 'e2e-signed'")), {
      timeout: 10000,
    });
    assert.notEqual(await statusOf(d, 'e2e-signed'), 'disabled', 'state restored, still enabled');
  });

  it('Plugin Manager: Delete removes a plugin for good and refreshes the list; bundled ones cannot be deleted', async () => {
    const dir = join(home, 'plugins-dev', 'e2e-dev');
    plugin(
      dir,
      {
        id: 'e2e-dev',
        name: 'E2E Dev',
        version: '0.1.0',
        engine: '^1.0.0',
        contributes: { commands: [{ id: 'e2e-dev.x', title: 'X' }] },
      },
      {},
    );
    await ipc(d, 'plugins_rescan', {});
    await d.run('plugins.disable', { plugin: 'e2e-dev' });
    await d.run('workbench.showPlugins');
    await waitUntil(async () => exists(d, '[data-plugin="e2e-dev"] [data-action="delete"]:not([disabled])'), {
      timeout: 10000,
      message: 'no Delete button on the development plugin',
    });
    const bundled = await d.execute(() =>
      [...document.querySelectorAll('.plugin-card')]
        .filter((c) => c.querySelector('.pill')?.textContent === 'bundled')
        .map((c) => c.querySelector('[data-action="delete"]')?.disabled),
    );
    assert.ok(bundled.length > 0, 'bundled plugins listed');
    assert.ok(
      bundled.every((x) => x === true),
      'Delete is disabled on bundled plugins',
    );

    await click(d, '[data-plugin="e2e-dev"] [data-action="delete"]');
    await answer(d, 'Delete');
    await waitUntil(async () => !(await exists(d, '[data-plugin="e2e-dev"]')), {
      timeout: 10000,
      message: 'the deleted plugin is still in the list',
    });
    assert.ok(!existsSync(dir), 'its folder is gone');
    assert.ok(!(await commandIds(d)).includes('e2e-dev.x'), 'its commands are gone');
    await waitUntil(
      () =>
        !(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))['plugins.disabled'] ?? []).includes('e2e-dev'),
      { timeout: 5000, message: 'still in plugins.disabled' },
    );
  });

  it('New Plugin with Claude: the PE imports panel builds, loads, shows a real build and is kept', async () => {
    await buildWithClaude(d, 'A panel that shows the PE imports of the current build output', 'pe-imports');
    await waitIdle(d);
    const transcript = await text(d, '[data-transcript]');
    for (const t of [
      'opcode: plugin_validate',
      'opcode: plugin_load',
      'opcode: plugin_logs',
      'opcode: run_plugin_tests',
    ])
      assert.ok(transcript.includes(t), `${t} in ${transcript}`);
    assert.match(transcript, /pe-imports is active; 1 test\(s\) passed, 0 failed/);
    // The diff view: what Claude wrote compared with the scaffold.
    await click(d, '[data-tab="files"]');
    await d.waitFor('[data-file="panel.html"]', { timeout: 10000 });
    assert.match(await text(d, '[data-files]'), /extension\.js\s*changed/);
    assert.match(await text(d, '[data-files]'), /panel\.html\s*new/);
    await d.execute(() =>
      [...document.querySelectorAll('[role=tab]')].find((b) => b.textContent === 'Progress')?.click(),
    );
    if (HAVE_GCC) {
      // Build a program; the panel lists its imports.
      const dir = join(work, 'pe');
      mkdirSync(dir, { recursive: true });
      const c = join(dir, 'hello.c');
      writeFileSync(c, '#include <windows.h>\nint main(void) { return (int)GetTickCount() & 0; }\n');
      await ipc(d, 'workspace_open', { path: dir });
      await d.run('file.open', { path: c });
      await d.execute(() => document.querySelector('[data-build-result]')?.removeAttribute('data-build-result'));
      await d.fire('build.build');
      await waitUntil(async () => (await attr(d, '[data-build-result]', 'data-build-result')) !== null, {
        timeout: 120000,
        message: 'build did not finish',
      });
      const r = await d.run('pe-imports.refresh');
      assert.ok(
        r.imports.some((i) => /kernel32/i.test(i.dll)),
        JSON.stringify(r),
      );
      await d.waitFor('iframe[data-webview="pe-imports:imports"]', { timeout: 10000 });
      await d.switchToFrame('iframe[data-webview="pe-imports:imports"]');
      try {
        await waitUntil(async () => /kernel32/i.test(await d.execute(() => document.body.textContent)), {
          timeout: 10000,
          message: 'imports not shown in the panel',
        });
      } finally {
        await d.switchToFrame(null);
      }
    }
    await d.run('claude.show');
    await click(d, '[data-action="keep"]');
    await waitUntil(() => existsSync(join(home, 'plugins', 'pe-imports', 'plugin.json')), { timeout: 10000 });
    await waitUntil(() => !existsSync(join(home, 'plugins-dev', 'pe-imports')), {
      timeout: 10000,
      message: 'the workspace is still there',
    });
    assert.ok(!existsSync(join(home, 'plugins', 'pe-imports', 'CLAUDE.md')), 'workspace extras are not installed');
    await waitUntil(async () => (await commandIds(d)).includes('pe-imports.refresh'), { timeout: 10000 });
  });

  it('New Plugin with Claude: the calling-convention panel follows the cursor; Revise; Discard', async () => {
    await buildWithClaude(
      d,
      "Show a live x64 calling-convention cheat-sheet panel that highlights the current function's register usage",
      'cc-sheet',
    );
    await waitIdle(d);
    const asm = join(work, 'sum.asm');
    writeFileSync(asm, 'sum:\n    mov eax, ecx\n    add eax, edx\n    ret\nother:\n    xor r8d, r8d\n    ret\n');
    await d.run('file.open', { path: asm });
    await d.run('cc-sheet.show');
    await waitUntil(
      async () => /Function `?sum`? uses: `?rax`?, `?rcx`?, `?rdx`?/.test(await text(d, '.markdown-panel')),
      {
        timeout: 10000,
        message: `cheat sheet: ${await text(d, '.markdown-panel')}`,
      },
    );
    await d.run('claude.show');
    await click(d, '[data-action="revise"]');
    await answer(d, 'call it revised');
    await waitUntil(
      async () => /Revised: renamed to "Calling Convention \(revised\)"/.test(await text(d, '[data-transcript]')),
      {
        timeout: 30000,
      },
    );
    await waitIdle(d);
    await click(d, '[data-action="discard"]');
    await waitUntil(() => !existsSync(join(home, 'plugins-dev', 'cc-sheet')), { timeout: 10000 });
    await waitUntil(async () => !(await commandIds(d)).includes('cc-sheet.show'), { timeout: 10000 });
  });

  it('New Plugin with Claude: the 6502 language asks for permission mid-session, highlights and builds with cc65', async () => {
    await buildWithClaude(
      d,
      'Add a 6502 assembler language mode with ca65/ACME syntax highlighting and a build task that runs cc65',
      'lang-6502',
    );
    // plugin_load waits for the user to approve process:spawn.
    await waitUntil(() => exists(d, '[data-approval="lang-6502"] [data-action="approve"]'), {
      timeout: 30000,
      message: 'no permission request for the generated plugin',
    }).catch(async (e) => {
      throw new Error(
        `${e.message}; status ${await statusOf(d, 'lang-6502')}; transcript: ${await text(d, '[data-transcript]')}; toasts: ${(await toasts(d)).join(' | ')}`,
      );
    });
    await click(d, '[data-approval="lang-6502"] [data-action="approve"]');
    await d.run('claude.show');
    await waitIdle(d);
    assert.match(await text(d, '[data-transcript]'), /lang-6502 is active; 1 test\(s\) passed/);
    const src = join(work, 'demo.s65');
    writeFileSync(src, '        .segment "CODE"\nstart:  lda #$01\n        sta $d020\n        bogus #3\n        rts\n');
    await d.run('file.open', { path: src });
    await waitUntil(async () => (await text(d, '.statusbar')).includes('ca65'), { message: 'language mode not ca65' });
    // The grammar colours mnemonics: Monaco gives them their own token class.
    await waitUntil(
      async () =>
        d.execute(() => {
          const spans = [...document.querySelectorAll('.view-line span span')];
          const lda = spans.find((s) => s.textContent === 'lda');
          const start = spans.find((s) => s.textContent?.startsWith('start'));
          return !!lda && !!start && lda.className !== start.className;
        }),
      { timeout: 10000, message: 'ca65 grammar not applied' },
    );
    if (existsSync(CL65)) {
      await ipc(d, 'settings_set', { key: 'lang6502.cl65Path', value: CL65 });
      const bad = await d.run('lang-6502.build');
      assert.equal(bad.code, 1);
      await d.run('workbench.showProblems');
      await waitUntil(async () => /Expected/.test(await text(d, '.problems-panel')), {
        timeout: 10000,
        message: 'cc65 error not in Problems',
      }).catch(async (e) => {
        const log = await d.run('plugins.showLog', { plugin: 'lang-6502' }).then(() => text(d, '.output-panel'));
        throw new Error(
          `${e.message}; build: ${JSON.stringify(bad)}; problems: ${await text(d, '.problems-panel')}; log: ${log}`,
        );
      });
      writeFileSync(src, '        .segment "CODE"\nstart:  lda #$01\n        sta $d020\n        rts\n');
      await new Promise((r) => setTimeout(r, 600));
      const good = await d.run('lang-6502.build');
      assert.equal(good.code, 0);
      assert.ok(existsSync(join(work, 'demo.prg')), 'cc65 built the program');
    }
    await d.run('claude.show');
    await click(d, '[data-action="keep"]');
    await waitUntil(() => existsSync(join(home, 'plugins', 'lang-6502', 'grammars', 'ca65.json')), { timeout: 10000 });
  });

  it('failure path: a broken plugin is fixed after plugin_validate; a denied tool stays denied', async () => {
    await buildWithClaude(d, 'A broken hello plugin', 'broken-hello');
    await waitUntil(() => exists(d, '[data-approval="Bash"] [data-action="deny"]'), {
      timeout: 30000,
      message: 'no approval request for Bash',
    });
    assert.match(await text(d, '[data-transcript]'), /plugin_validate found: .*extension\.js/);
    await click(d, '[data-approval="Bash"] [data-action="deny"]');
    await waitIdle(d);
    const t = await text(d, '[data-transcript]');
    assert.match(t, /You declined npm install/);
    assert.match(t, /broken-hello is active/);
    await click(d, '[data-action="discard"]');
    await waitUntil(() => !existsSync(join(home, 'plugins-dev', 'broken-hello')), { timeout: 10000 });
  });

  it('context action: Ask Claude about this selection reaches Claude with the IDE state', async () => {
    const f = join(work, 'sel.c');
    writeFileSync(f, 'int answer(void) { return 42; }\n');
    await d.run('file.open', { path: f });
    await d.fire('claude.askSelection');
    await answer(d, 'what does this do');
    await waitUntil(
      async () => /You asked about .*sel\.c: what does this do/.test(await text(d, '[data-transcript]')),
      {
        timeout: 30000,
        message: `no answer: ${await text(d, '[data-transcript]')}`,
      },
    );
  });

  it('failure path: Claude Code missing', async () => {
    await ipc(d, 'settings_set', { key: 'claude.launcher', value: ['C:\\nope\\claude.exe'] });
    try {
      await d.fire('claude.newChat');
      await answer(d, 'hello');
      await waitUntil(async () => /Could not start Claude Code/.test(await text(d, '[data-transcript]')), {
        timeout: 15000,
      });
    } finally {
      await ipc(d, 'settings_set', { key: 'claude.launcher', value: [process.execPath, FAKE] });
    }
  });
});
