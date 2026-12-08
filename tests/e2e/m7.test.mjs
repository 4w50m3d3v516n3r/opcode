// M7 acceptance (UI): accessibility audit (axe-core, WCAG 2.1 A/AA) of the
// main views in every bundled theme family, keyboard-only use, high
// contrast, zoom range, themes (all bundled themes apply; import; the live
// theme editor exports a plugin), keymaps (presets, remapping with conflict
// detection). Failure paths: an invalid theme file, a conflicting shortcut.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch, waitUntil } from './harness.mjs';

const require = createRequire(import.meta.url);
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
const text = (d, sel) => d.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), sel);
const exists = (d, sel) => d.execute((s) => !!document.querySelector(s), sel);
const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const toasts = (d) => d.execute(() => [...document.querySelectorAll('.toast-body')].map((e) => e.textContent ?? ''));

/** axe-core on the whole page; returns violations (impact serious/critical by default). */
async function audit(d, impacts = ['serious', 'critical']) {
  // axe's source runs as the WebDriver script itself (in the page, once).
  if (!(await d.execute(() => !!window.axe)))
    await d.cmd('POST', '/execute/sync', {
      script: `${AXE}
;return true;`,
      args: [],
    });
  const r = await d.executeAsync(() =>
    window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      resultTypes: ['violations'],
    }),
  );
  return r.violations
    .filter((v) => impacts.includes(v.impact))
    .map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes
        .slice(0, 4)
        .map((n) => `${n.target.join(' ')} — ${n.failureSummary?.split('\n')[1]?.trim() ?? ''}`),
      count: v.nodes.length,
    }));
}

const VIEWS = [
  ['welcome', 'workbench.showWelcome'],
  ['editor + explorer', null],
  ['settings', 'workbench.openSettings'],
  ['plugins', 'workbench.showPlugins'],
  ['packages', 'packages.show'],
  ['claude', 'claude.show'],
  ['theme editor', 'theme.edit'],
  ['keyboard shortcuts', 'keybindings.open'],
  ['new project', 'project.new'],
  ['problems', 'workbench.showProblems'],
  ['breakpoints', 'debug.showBreakpoints'],
  ['watch', 'debug.showWatch'],
];

describe('M7 polish', () => {
  let app;
  let d;
  let work;

  before(async () => {
    app = await launch((h) => {
      mkdirSync(join(h, 'work', 'src'), { recursive: true });
      writeFileSync(join(h, 'work', 'src', 'main.c'), '#include <stdio.h>\nint main(void) { puts("hi"); return 0; }\n');
    });
    d = app.driver;
    work = join(app.home, 'work');
    // axe cannot see the Mica backdrop behind translucent chrome (it assumes
    // white); Mica follows the theme's light/dark kind, so measure opaque.
    await ipc(d, 'settings_set', { key: 'window.material', value: 'none' });
    await ipc(d, 'workspace_open', { path: work });
    await d.run('file.open', { path: join(work, 'src', 'main.c') });
    await d.waitFor('.monaco-editor', { timeout: 20000 });
  });
  after(async () => {
    await app?.close();
  });

  for (const theme of ['opcode-dark', 'opcode-light', 'high-contrast']) {
    it(`accessibility: no serious WCAG 2.1 AA violations in the main views (${theme})`, async () => {
      await ipc(d, 'settings_set', { key: 'workbench.colorTheme', value: theme });
      await settle(600);
      const found = [];
      for (const [name, cmd] of VIEWS) {
        if (cmd) await d.run(cmd);
        await settle();
        for (const v of await audit(d)) found.push({ view: name, ...v });
      }
      // Group by rule for a readable failure.
      const byRule = {};
      for (const f of found) (byRule[f.id] ??= { help: f.help, views: new Set(), nodes: f.nodes }).views.add(f.view);
      const report = Object.entries(byRule)
        .map(([id, r]) => `${id}: ${r.help} [${[...r.views].join(', ')}]\n    ${r.nodes.join('\n    ')}`)
        .join('\n');
      assert.equal(found.length, 0, `axe found:\n${report}`);
    });
  }
  it('every bundled theme applies, with every token', async () => {
    const dir = join(import.meta.dirname, '..', '..', 'plugins', 'themes-core', 'themes');
    const ids = JSON.parse(readFileSync(join(dir, '..', 'plugin.json'), 'utf8')).contributes.themes.map((t) => t.id);
    assert.ok(ids.length >= 10, `${ids.length} themes`);
    for (const id of ids) {
      await ipc(d, 'settings_set', { key: 'workbench.colorTheme', value: id });
      const want = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')).tokens;
      await waitUntil(
        async () =>
          (await d.execute(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--op-surface-0').trim(),
          )) === want['surface.0'],
        { timeout: 5000, message: `${id} not applied` },
      );
      const asm = await d.execute(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--op-asm-mnemonic-control').trim(),
      );
      assert.equal(asm, want['asm.mnemonic.control'], `${id}: assembly tokens`);
    }
    await ipc(d, 'settings_set', { key: 'workbench.colorTheme', value: 'opcode-dark' });
  });

  it('imports a VS Code theme, edits it live and exports it as a theme plugin', async () => {
    const file = join(work, 'my-theme.json');
    writeFileSync(
      file,
      JSON.stringify({
        name: 'E2E Imported',
        type: 'dark',
        colors: { 'editor.background': '#14161c', 'editor.foreground': '#e0e0e0', focusBorder: '#ff8800' },
        tokenColors: [{ scope: 'keyword', settings: { foreground: '#ff79c6' } }],
      }),
    );
    assert.equal(await d.run('theme.import', { path: file }), 'E2E Imported');
    await d.waitFor('[data-token="surface.0"]', { timeout: 10000 });
    const cssVar = (v) => d.execute((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), v);
    assert.equal(await cssVar('--op-surface-0'), '#14161c', 'the imported theme is previewed');
    // Live: change a token, see it at once.
    await d.execute(() => {
      const el = document.querySelector('[data-token="accent.base"] .te-hex');
      el.value = '#00cc66';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await waitUntil(async () => (await cssVar('--op-accent-base')) === '#00cc66', { message: 'not applied live' });
    await d.execute(() => document.querySelector('[data-action="export-theme"]').click());
    const dir = join(app.home, 'plugins', 'theme-e2e-imported');
    await waitUntil(() => existsSync(join(dir, 'theme.json')), { timeout: 10000, message: 'no theme plugin' });
    const saved = JSON.parse(readFileSync(join(dir, 'theme.json'), 'utf8'));
    assert.equal(saved.tokens['accent.base'], '#00cc66');
    assert.equal(saved.tokens['syntax.keyword'], '#ff79c6');
    await waitUntil(
      async () =>
        (await ipc(d, 'settings_set', { key: 'workbench.colorTheme', value: 'theme-e2e-imported' })) !== undefined,
    );
    await waitUntil(async () => (await cssVar('--op-accent-base')) === '#00cc66', {
      timeout: 10000,
      message: 'the exported theme does not apply as a plugin',
    });
    await ipc(d, 'settings_set', { key: 'workbench.colorTheme', value: 'opcode-dark' });
  });

  it('failure path: an invalid theme file is reported, nothing changes', async () => {
    const bad = join(work, 'broken.tmTheme');
    writeFileSync(bad, '<plist><dict><key>name</key><string>x</string>');
    assert.equal(await d.run('theme.import', { path: bad }), null);
    await waitUntil(async () => (await toasts(d)).some((t) => t.includes('Could not import the theme')), {
      message: 'no error',
    });
  });

  it('keymaps: presets change shortcuts; remapping detects conflicts', async () => {
    await d.run('keybindings.open');
    await d.waitFor('[data-field="kb-search"]', { timeout: 10000 });
    const row = (cmd) => text(d, `tr[data-command="${cmd}"]`);
    await ipc(d, 'settings_set', { key: 'keyboard.keymap', value: 'visual-studio' });
    await waitUntil(async () => (await row('workbench.closeActiveEditor')).includes('Ctrl+F4'), {
      message: 'Visual Studio preset not applied',
    });
    await ipc(d, 'settings_set', { key: 'keyboard.keymap', value: 'vscode' });
    await waitUntil(async () => !(await row('build.build')).includes('F7'), { message: 'VS Code preset kept F7' });
    await ipc(d, 'settings_set', { key: 'keyboard.keymap', value: 'default' });
    await waitUntil(async () => (await row('build.build')).includes('F7'));
    // Remap "Zoom Reset" to F7, which Build uses: the recorder warns, Assign moves it.
    await d.execute(() =>
      document.querySelector('tr[data-command="workbench.zoomReset"] [data-action="change"]').click(),
    );
    await d.waitFor('[data-recorder]', { timeout: 5000 });
    await d.cmd('POST', '/actions', {
      actions: [
        {
          type: 'key',
          id: 'kbd',
          actions: [
            { type: 'keyDown', value: '' },
            { type: 'keyUp', value: '' },
          ],
        },
      ],
    });
    await waitUntil(() => exists(d, '[data-conflict]'), { message: 'no conflict warning' });
    assert.match(await text(d, '[data-conflict]'), /build\.build/);
    await d.execute(() => document.querySelector('[data-action="assign"]').click());
    await waitUntil(async () => (await row('workbench.zoomReset')).includes('F7'), { message: 'not assigned' });
    assert.ok(!(await row('build.build')).includes('F7'), 'F7 removed from Build');
    const user = (await ipc(d, 'bootstrap', {})).settings.values['keyboard.bindings'];
    assert.deepEqual(user, [
      { key: 'f7', command: '-build.build' },
      { key: 'f7', command: 'workbench.zoomReset' },
    ]);
    // Reset puts Build's F7 back.
    await d.execute(() =>
      document.querySelector('tr[data-command="workbench.zoomReset"] [data-action="reset"]').click(),
    );
    await ipc(d, 'settings_set', { key: 'keyboard.bindings', value: [] });
    await waitUntil(async () => (await row('build.build')).includes('F7'));
  });

  it('keyboard: a focused tab closes with Delete (no nested controls in tabs)', async () => {
    await d.run('workbench.showWelcome');
    await d.waitFor('.dock-tab[title="Welcome"] [role="tab"]', { timeout: 5000 });
    await d.execute(() => document.querySelector('.dock-tab[title="Welcome"] [role="tab"]').focus());
    await d.cmd('POST', '/actions', {
      actions: [
        {
          type: 'key',
          id: 'kbd',
          actions: [
            { type: 'keyDown', value: '' },
            { type: 'keyUp', value: '' },
          ],
        },
      ],
    });
    await waitUntil(async () => !(await exists(d, '.dock-tab[title="Welcome"]')), {
      message: 'Delete did not close the tab',
    });
  });
});

describe('M7 auto-update (local test server)', () => {
  // A real 0.1.1 package (the signature covers the version): built once with
  // the version set to 0.1.1 and kept in target/update-test (docs/RELEASING.md).
  const SETUP = join(import.meta.dirname, '..', '..', 'target', 'update-test', 'Opcode_0.1.1_x64-setup.exe');
  const HAVE = existsSync(SETUP) && existsSync(`${SETUP}.sig`);
  let app;
  let d;
  let server;
  let base;
  let manifest;

  before(async () => {
    if (!HAVE) return;
    const { createServer } = await import('node:http');
    server = createServer((req, res) => {
      if (req.url === '/latest.json') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(manifest));
      } else if (req.url === '/Opcode-setup.exe') res.end(readFileSync(SETUP));
      else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
    app = await launch();
    d = app.driver;
  });
  after(async () => {
    await app?.close();
    server?.close();
  });

  const announce = (version, signature) => {
    manifest = {
      version,
      notes: 'E2E test release',
      pub_date: '2026-11-30T00:00:00Z',
      platforms: { 'windows-x86_64': { signature, url: `${base}/Opcode-setup.exe` } },
    };
  };

  it('finds a newer version, downloads it and verifies its signature', {
    skip: !HAVE && 'no 0.1.1 update package in target/update-test',
  }, async () => {
    announce('0.1.1', readFileSync(`${SETUP}.sig`, 'utf8'));
    await ipc(d, 'settings_set', { key: 'updates.endpoint', value: `${base}/latest.json` });
    const c = await ipc(d, 'updates_check', {});
    assert.deepEqual([c.enabled, c.available, c.current, c.version], [true, true, '0.1.0', '0.1.1']);
    const dl = await ipc(d, 'updates_download', {});
    assert.equal(dl.verified, true);
    assert.equal(dl.bytes, readFileSync(SETUP).length);
  });

  it('failure path: a package whose signature does not match is refused', {
    skip: !HAVE && 'no installer',
  }, async () => {
    // The right version, but one byte of the signature changed.
    const sig = Buffer.from(readFileSync(`${SETUP}.sig`, 'utf8'), 'base64')
      .toString('utf8')
      .split('\n');
    sig[1] = `${sig[1].slice(0, 10)}${sig[1][10] === 'A' ? 'B' : 'A'}${sig[1].slice(11)}`;
    announce('0.1.1', Buffer.from(sig.join('\n')).toString('base64'));
    const c = await ipc(d, 'updates_check', {});
    assert.equal(c.version, '0.1.1');
    await assert.rejects(ipc(d, 'updates_download', {}), (e) => {
      assert.match(String(e), /update download failed/);
      assert.doesNotMatch(String(e), /announced version/, 'must fail on the signature, not the version');
      assert.match(String(e), /signature|verif/i);
      return true;
    });
  });

  it('is up to date when the server has no newer version; refuses plain http elsewhere', {
    skip: !HAVE && 'no installer',
  }, async () => {
    manifest = { ...manifest, version: '0.1.0' };
    const c = await ipc(d, 'updates_check', {});
    assert.deepEqual([c.enabled, c.available], [true, false]);
    await ipc(d, 'settings_set', { key: 'updates.endpoint', value: 'http://updates.example.org/latest.json' });
    await assert.rejects(ipc(d, 'updates_check', {}), /must use https/);
    await ipc(d, 'settings_set', { key: 'updates.endpoint', value: '' });
    assert.equal((await ipc(d, 'updates_check', {})).enabled, false);
  });
});
