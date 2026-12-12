// Full auto-update cycle on this machine (opt-in, not part of `npm test`):
// install Opcode 0.1.0 silently into a scratch folder, let the INSTALLED app
// find 0.1.1 on a local server, download and verify it, install it (Tauri runs
// the NSIS installer passively and restarts), check the installed version,
// then uninstall. Does not run where Opcode is installed: the installer would
// take over that installation's shortcut and registry entries.
//   node tests/e2e/update-install.mjs
// Needs target/release/bundle/nsis/Opcode_0.1.0_x64-setup.exe and
// target/update-test/Opcode_0.1.1_x64-setup.exe(.sig).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installedIn, rememberedFolder, restoreRememberedFolder } from './install-location.mjs';

const installed = installedIn();
assert.equal(installed, '', `Opcode is installed in ${installed}: uninstall it first`);

const ROOT = join(import.meta.dirname, '..', '..');
const SETUP_OLD = join(ROOT, 'target', 'release', 'bundle', 'nsis', 'Opcode_0.1.0_x64-setup.exe');
const SETUP_NEW = join(ROOT, 'target', 'update-test', 'Opcode_0.1.1_x64-setup.exe');
for (const f of [SETUP_OLD, SETUP_NEW, `${SETUP_NEW}.sig`]) assert.ok(existsSync(f), `missing ${f}`);

// The next installer would go on using the scratch folder.
const remembered = rememberedFolder();
process.on('exit', () => restoreRememberedFolder(remembered));

const dir = mkdtempSync(join(tmpdir(), 'opcode-install-'));
const exe = join(dir, 'opcode.exe');
/** The installed version, from the installer's uninstall entry (the program's
 *  file version comes from Cargo, the package version from tauri.conf.json). */
const fileVersion = () =>
  execFileSync('powershell.exe', [
    '-NoProfile',
    '-Command',
    `Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Get-ItemProperty | Where-Object { $_.DisplayName -eq 'Opcode' } | Select-Object -First 1 -ExpandProperty DisplayVersion`,
  ])
    .toString()
    .trim();
const hash = () => execFileSync('certutil', ['-hashfile', exe, 'SHA256']).toString().split(/\r?\n/)[1]?.trim();

console.log(`1. installing 0.1.0 into ${dir}`);
// NSIS: /S silent, /D=<dir> must be the last argument and unquoted.
let r = spawnSync(SETUP_OLD, ['/S', `/D=${dir}`], { stdio: 'inherit' });
assert.equal(r.status, 0, 'installer failed');
assert.ok(existsSync(exe), 'opcode.exe not installed');
console.log(`   installed version: ${fileVersion()}`);
const before = hash();

const server = createServer((req, res) => {
  if (req.url === '/latest.json') {
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        version: '0.1.1',
        notes: 'update-install test',
        pub_date: '2026-11-30T00:00:00Z',
        platforms: {
          'windows-x86_64': {
            signature: readFileSync(`${SETUP_NEW}.sig`, 'utf8'),
            url: `http://127.0.0.1:${server.address().port}/setup.exe`,
          },
        },
      }),
    );
  } else if (req.url === '/setup.exe') res.end(readFileSync(SETUP_NEW));
  else res.writeHead(404).end();
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

try {
  console.log('2. the installed app checks, downloads and installs 0.1.1');
  process.env.OPCODE_E2E_APP = exe;
  const { launch } = await import('./harness.mjs');
  const app = await launch();
  const d = app.driver;
  const ipc = (cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
  await ipc('settings_set', {
    key: 'updates.endpoint',
    value: `http://127.0.0.1:${server.address().port}/latest.json`,
  });
  const c = await ipc('updates_check', {});
  console.log(`   check: ${c.current} → ${c.version}`);
  assert.deepEqual([c.available, c.current, c.version], [true, '0.1.0', '0.1.1']);
  const dl = await ipc('updates_download', {});
  console.log(`   downloaded ${dl.bytes} bytes, signature verified: ${dl.verified}`);
  // Installing exits the app and runs the installer. Do not close the
  // WebDriver session yet: that would end the process tree, installer included.
  void ipc('updates_install', {}).catch(() => {});

  console.log('3. waiting for the passive installer');
  let v = '';
  for (let i = 0; i < 180 && v !== '0.1.1'; i++) {
    await new Promise((ok) => setTimeout(ok, 1000));
    try {
      v = fileVersion();
    } catch {}
  }
  await new Promise((ok) => setTimeout(ok, 3000)); // let the installer finish writing
  await app.close().catch(() => {});
  console.log(`   installed version now: ${v}; program replaced: ${hash() !== before}`);
  assert.equal(v, '0.1.1', 'the update did not install');
} finally {
  server.close();
  console.log('4. uninstalling');
  // Close the restarted app first: only the one running from the scratch folder.
  spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Get-Process opcode -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq '${exe}' } | Stop-Process -Force`,
    ],
    { stdio: 'ignore' },
  );
  const un = join(dir, 'uninstall.exe');
  if (existsSync(un)) {
    r = spawnSync(un, ['/S'], { stdio: 'inherit' });
    for (let i = 0; i < 60 && existsSync(exe); i++) await new Promise((ok) => setTimeout(ok, 500));
  }
  console.log(`   opcode.exe removed: ${!existsSync(exe)}`);
  rmSync(dir, { recursive: true, force: true });
}
console.log('update cycle OK');
