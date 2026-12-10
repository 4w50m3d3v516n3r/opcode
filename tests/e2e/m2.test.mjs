// M2 acceptance: detection, setup wizard, installers, probes, repair loop.
// Needs an MSYS2 at C:\msys64 (the "existing install" case). The isolated
// clean-install root (F:\opcode-test\msys64) is used when present.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Keys, launch, waitUntil, writeSettings } from './harness.mjs';

const MSYS2 = 'C:\\msys64';
const CLEAN_ROOT = process.env.OPCODE_E2E_CLEAN_ROOT ?? 'F:\\opcode-test\\msys64';
const UCRT = `msys2:${MSYS2}:ucrt64`;
const HAVE_MSYS2 = existsSync(join(MSYS2, 'usr', 'bin', 'msys-2.0.dll'));

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
// CSS treats '\' in attribute values as an escape: double it.
const envSel = (id) => `[data-env-id="${id.replace(/\\/g, '\\\\')}"]`;
const attr = (d, sel, name) => d.execute((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name);

describe('M2 toolchains & setup', { skip: !HAVE_MSYS2 && 'no MSYS2 at C:\\msys64' }, () => {
  let app;
  let d;

  before(async () => {
    app = await launch((home) => writeSettings(home, { 'toolchains.showSetupOnStartup': true }));
    d = app.driver;
  });
  after(async () => {
    await app?.close();
  });

  const toolchainsJson = () => JSON.parse(readFileSync(join(app.home, 'toolchains.json'), 'utf8'));

  it('opens Toolchain Setup on first start and detects the existing MSYS2 without reinstalling', async () => {
    await d.waitFor('.setup', { timeout: 15000 });
    assert.equal(await attr(d, '[data-status]', 'data-status'), 'notConfigured');
    await d.waitFor(envSel(UCRT), { timeout: 60000 });
    await (await d.$(envSel(UCRT))).click();
    for (const tool of ['gcc', 'g++', 'as', 'ld', 'gdb', 'nasm']) {
      await waitUntil(async () => (await attr(d, `[data-tool="${tool}"]`, 'data-state')) === 'found', {
        message: `${tool} was not detected in C:\\msys64`,
      });
    }
  });

  it('failure path: a broken tool fails validation with the exact command and is never saved as ready', async () => {
    // Point NASM at a program that is not NASM (the "point to it" path, via IPC).
    const hints = { overrides: { nasm: 'C:\\Windows\\System32\\where.exe' } };
    const reports = await ipc(d, 'toolchains_detect', { hints: { ...hints, searchDefaults: true } });
    const env = reports.find((r) => r.environment.id === UCRT);
    assert.equal(env.tools.find((t) => t.id === 'nasm').state, 'broken');
    const r = await ipc(d, 'toolchains_validate', { args: { environmentId: UCRT, skipped: [], hints } });
    const nasm = r.results.find((p) => p.id === 'nasm-hello');
    assert.equal(nasm.state, 'failed');
    assert.deepEqual(nasm.fix, { kind: 'installTools', tools: ['nasm'] });
    assert.equal(r.config.status, 'incomplete');
    assert.equal(toolchainsJson().configs.x64.status, 'incomplete', 'saved, but never as ready');
    await waitUntil(async () => (await attr(d, '[data-toolchain]', 'data-toolchain')) === 'incomplete', {
      message: 'status bar did not show "not ready"',
    });
  });

  it('streams installer events from the app (dry run into a new folder)', async () => {
    const r = await ipc(d, 'toolchains_install', {
      args: { components: ['msys2', 'gcc', 'nasm'], msys2Root: join(app.home, 'new-msys64'), dryRun: true },
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.done.type, 'done');
  });

  it('repair loop: installs only what is missing, then validates to Ready', { timeout: 20 * 60_000 }, async () => {
    await d.run('toolchains.setup');
    await (await d.waitFor(envSel(UCRT), { timeout: 60000 })).click();
    const missing = await d.execute(() => !!document.querySelector('[data-action="install-missing"]'));
    if (missing) {
      await (await d.$('[data-action="install-missing"]')).click();
      // The installer runs pacman --needed; afterwards the wizard re-detects and validates by itself.
      await waitUntil(async () => (await attr(d, '[data-install-ok]', 'data-install-ok')) === 'true', {
        timeout: 15 * 60_000,
        interval: 2000,
        message: 'installation did not finish',
      });
    } else {
      await (await d.$('[data-action="validate"]')).click();
    }
    await waitUntil(async () => (await attr(d, '[data-result]', 'data-result')) !== null, {
      timeout: 5 * 60_000,
      interval: 1000,
      message: 'validation did not finish',
    });
    const states = await d.execute(() =>
      Object.fromEntries(
        [...document.querySelectorAll('[data-probe]')].map((e) => [
          e.getAttribute('data-probe'),
          e.getAttribute('data-state'),
        ]),
      ),
    );
    assert.deepEqual(
      Object.entries(states).filter(([, s]) => s !== 'passed'),
      [],
      `probes not passed: ${JSON.stringify(states)}`,
    );
    assert.equal(await attr(d, '[data-result]', 'data-result'), 'ready');
    assert.equal(toolchainsJson().configs.x64.status, 'ready');
    assert.equal(await attr(d, '[data-toolchain]', 'data-toolchain'), 'ready');
  });

  it('the MSYS2 shell uses the validated toolchain, not the user PATH', async () => {
    await d.run('terminal.newMsys2');
    await d.waitFor('.xterm-rows', { timeout: 15000 });
    await waitUntil(
      async () =>
        // `#` for an administrator (as on CI runners), `$` otherwise.
        /[$#]\s*$/.test((await d.execute(() => document.querySelector('.xterm-rows')?.textContent ?? '')).trimEnd()),
      {
        timeout: 30000,
        message: 'bash prompt did not appear',
      },
    );
    await d.typeKeys(`gcc --version | head -n1; echo MSYSTEM=$MSYSTEM${Keys.Enter}`);
    await waitUntil(
      async () =>
        (await d.execute(() => document.querySelector('.xterm-rows')?.textContent ?? '')).includes('MSYSTEM=UCRT64'),
      {
        timeout: 15000,
        message: 'shell output did not appear',
      },
    );
    const text = await d.execute(() => document.querySelector('.xterm-rows')?.textContent ?? '');
    assert.match(text, /Built by MSYS2 project/);
  });

  it('validates the clean-installed MSYS2 as well', {
    skip: !existsSync(join(CLEAN_ROOT, 'usr', 'bin', 'msys-2.0.dll')) && 'no clean-install root',
  }, async () => {
    const hints = { msys2Roots: [CLEAN_ROOT], searchDefaults: false };
    const reports = await ipc(d, 'toolchains_detect', { hints });
    const env = reports.find((r) => r.environment.root?.toLowerCase() === CLEAN_ROOT.toLowerCase());
    assert.ok(env, 'clean root not detected');
    assert.equal(env.missingRequired, 0);
    const r = await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [], hints } });
    assert.deepEqual(
      r.results.filter((p) => p.state !== 'passed').map((p) => p.id),
      [],
    );
    assert.equal(r.config.status, 'ready');
  });
});
