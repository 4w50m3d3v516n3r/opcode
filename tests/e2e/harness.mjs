// Starts tauri-driver + the release app in an isolated OPCODE_HOME and returns a
// WebDriver session. Requires: target/release/opcode.exe (npm run build:nobundle),
// tauri-driver (cargo install tauri-driver), msedgedriver (Get-EdgeDriver.ps1).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keys, WebDriver, waitUntil } from './webdriver.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
/** Performance budgets are measured on developer machines, not CI runners. */
export const PERF_SKIP = process.env.CI ? 'performance budgets are not measured on CI runners' : false;
export const APP = process.env.OPCODE_E2E_APP ?? join(repo, 'target/release/opcode.exe');
const DRIVER = join(here, '.drivers/msedgedriver.exe');
const TAURI_DRIVER = process.env.TAURI_DRIVER ?? join(homedir(), '.cargo/bin/tauri-driver.exe');
const PORT = 4444;

// Diagnostics (CI sets OPCODE_E2E_LOGS to a folder kept as an artifact), per
// launch: tauri-driver's and msedgedriver's output, the app's log
// (OPCODE_LOG), WebView2's own log, a screenshot of the app after each failed
// test, and when a launch fails a process list and a screenshot of the
// desktop. The profile of a launch with a failure is kept too.
const LOGS = process.env.OPCODE_E2E_LOGS;
/** The running launch: its driver, file stamp and whether a test failed. */
let current = null;

const fileSafe = (name) => name.replace(/[^\w.-]+/g, '_').slice(0, 80);

afterEach(async (t) => {
  if (!LOGS || !current?.driver || t.passed !== false) return;
  current.failed = true;
  try {
    const png = await current.driver.cmd('GET', '/screenshot');
    writeFileSync(join(LOGS, `failed-${current.stamp}-${fileSafe(t.name)}.png`), Buffer.from(png, 'base64'));
  } catch (e) {
    writeFileSync(join(LOGS, `failed-${current.stamp}-${fileSafe(t.name)}.txt`), String(e));
  }
});

/** Processes, listening ports and the desktop, when no session could start. */
function snapshot(stamp) {
  const out = join(LOGS, `launch-failed-${stamp}`);
  const script = `
$ErrorActionPreference = 'Continue'
Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(opcode|msedgewebview2|msedgedriver|tauri-driver)\\.exe$' } |
  ForEach-Object { "$($_.ProcessId) <- $($_.ParentProcessId) $($_.Name): $($_.CommandLine)" } | Out-File -Encoding utf8 '${out}.processes.txt'
Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -match '^(127\\.|::1|0\\.0\\.0\\.0)' } |
  ForEach-Object { "$($_.LocalAddress):$($_.LocalPort) pid $($_.OwningProcess)" } | Out-File -Encoding utf8 '${out}.ports.txt'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object Drawing.Bitmap $b.Width, $b.Height
[Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
$bmp.Save('${out}.png')
`;
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 30000 });
}

/** Write a user plugin into the isolated profile. */
export function writePlugin(home, id, manifest, files = {}) {
  const dir = join(home, 'plugins', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'plugin.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
}

/** Merge user settings into the isolated profile. */
export function writeSettings(home, values) {
  const file = join(home, 'settings.json');
  let current = {};
  try {
    current = JSON.parse(readFileSync(file, 'utf8'));
  } catch {}
  writeFileSync(file, JSON.stringify({ ...current, ...values }));
}

/**
 * `args` may be a function of the profile folder (e.g. to open a folder created there).
 * `home` replaces the temporary profile folder (it must not exist; it is removed on close).
 */
export async function launch(prepare, { args = [], home: fixedHome } = {}) {
  if (fixedHome) mkdirSync(fixedHome, { recursive: true });
  // The long form of the temp folder: on CI runners TEMP is an 8.3 short path
  // (C:\Users\RUNNER~1), while the app reports paths in their long form.
  const home = fixedHome ?? mkdtempSync(join(realpathSync.native(tmpdir()), 'opcode-e2e-'));
  // Fresh profiles would open Toolchain Setup over the Welcome page; suites opt in.
  // English, also on a German Windows: the suites look for English texts.
  writeSettings(home, { 'toolchains.showSetupOnStartup': false, 'ui.language': 'en' });
  prepare?.(home);
  args = typeof args === 'function' ? args(home) : args;
  const env = { ...process.env, OPCODE_HOME: home, OPCODE_BUNDLED_PLUGINS: join(repo, 'plugins') };
  const stamp = Date.now();
  let stdio = 'ignore';
  let native = DRIVER;
  if (LOGS) {
    mkdirSync(LOGS, { recursive: true });
    const fd = openSync(join(LOGS, `tauri-driver-${stamp}.log`), 'a');
    stdio = ['ignore', fd, fd];
    // tauri-driver passes msedgedriver only its port: a wrapper adds the log.
    native = join(LOGS, `msedgedriver-${stamp}.cmd`);
    writeFileSync(native, `@"${DRIVER}" %* --verbose "--log-path=${join(LOGS, `msedgedriver-${stamp}.log`)}"\r\n`);
    // The app (started by msedgedriver) inherits these.
    env.OPCODE_LOG = join(LOGS, `app-${stamp}.log`);
    env.OPCODE_WEBVIEW_ARGS = `--enable-logging --v=1 --log-file=${join(LOGS, `webview2-${stamp}.log`)}`;
  }
  current = { driver: null, stamp, failed: false };
  const launchState = current;
  const driverProc = spawn(TAURI_DRIVER, ['--port', String(PORT), '--native-driver', native], { env, stdio });
  const base = `http://127.0.0.1:${PORT}`;
  let driver;
  const close = async () => {
    await driver?.close();
    driverProc.kill();
    await new Promise((r) => setTimeout(r, 300));
    if (LOGS && launchState.failed) {
      try {
        cpSync(home, join(LOGS, `profile-${stamp}`), { recursive: true });
      } catch {}
    }
    if (current === launchState) current = null;
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    await waitUntil(
      async () => {
        try {
          return (await fetch(`${base}/status`)).ok;
        } catch {
          return false;
        }
      },
      { timeout: 15000, message: 'tauri-driver did not start' },
    );
    driver = await WebDriver.connect(base, { 'tauri:options': { application: APP, args } });
    launchState.driver = driver;
    await driver.waitFor('.titlebar', { timeout: 15000 });
  } catch (e) {
    if (LOGS) {
      launchState.failed = true;
      writeFileSync(join(LOGS, `launch-failed-${stamp}.txt`), String(e?.stack ?? e));
      snapshot(stamp);
    }
    await close(); // never leave tauri-driver/the app running
    throw e;
  }
  return { driver, home, close };
}

/**
 * Run a command through the menu bar, like a user would:
 * `runFromMenu(d, 'Tools', 'Hello', 'Say Hello')` (labels without access-key marks).
 */
export async function runFromMenu(driver, menu, ...items) {
  await (await driver.waitFor(`.menubar-item[data-menu="${menu.toLowerCase()}"]`, { timeout: 3000 })).click();
  for (const label of items) {
    let n = -1;
    await waitUntil(
      async () => {
        // The deepest popup first: a submenu's item wins over its parent's.
        n = await driver.execute((l) => {
          const items = [...document.querySelectorAll('.menu-popup .menu-item')];
          for (let i = items.length - 1; i >= 0; i--) {
            if (items[i].querySelector('.menu-label')?.textContent.trim() === l) return i;
          }
          return -1;
        }, label);
        return n >= 0;
      },
      { timeout: 3000, message: `menu item '${label}' did not appear` },
    );
    await (await driver.$$('.menu-popup .menu-item'))[n].click();
  }
}

/** Press Alt+<key> (menu access keys). */
export async function pressAlt(driver, key) {
  await driver.cmd('POST', '/actions', {
    actions: [
      {
        type: 'key',
        id: 'kbd',
        actions: [
          { type: 'keyDown', value: Keys.Alt },
          { type: 'keyDown', value: key },
          { type: 'keyUp', value: key },
          { type: 'keyUp', value: Keys.Alt },
        ],
      },
    ],
  });
  await driver.cmd('DELETE', '/actions');
}

export async function toastTexts(driver) {
  const toasts = await driver.$$('.toast-msg');
  return Promise.all(toasts.map((t) => t.text()));
}

export { Keys, waitUntil };

/** Labels of the innermost open menu; `!` marks the disabled ones. */
export const menuLabels = (driver) =>
  driver.execute(() => {
    const popups = [...document.querySelectorAll('.menu-popup')];
    return [...(popups.at(-1)?.querySelectorAll('.menu-item') ?? [])].map(
      (e) => (e.classList.contains('disabled') ? '!' : '') + e.querySelector('.menu-label').textContent,
    );
  });

/** A real click at a point of the window (button 2: the right one). */
export async function pointer(driver, x, y, button, double = false) {
  const click = [
    { type: 'pointerDown', button },
    { type: 'pointerUp', button },
  ];
  await driver.cmd('POST', '/actions', {
    actions: [
      {
        type: 'pointer',
        id: 'mouse',
        parameters: { pointerType: 'mouse' },
        actions: [{ type: 'pointerMove', origin: 'viewport', x, y }, ...click, ...(double ? click : [])],
      },
    ],
  });
  await driver.cmd('DELETE', '/actions');
}

/** The middle of the first element for `css`. */
export async function centerOf(driver, css) {
  const p = await driver.execute((q) => {
    const r = document.querySelector(q)?.getBoundingClientRect();
    return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, css);
  if (!p) throw new Error(`no ${css}`);
  return p;
}

/** Drag with the mouse from a point to where `to()` says once the drag shows
 *  its targets. With `cancel`, press Escape there before letting go. */
export async function drag(driver, from, to, { cancel = false } = {}) {
  const mouse = (actions) =>
    driver.cmd('POST', '/actions', {
      actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }],
    });
  const move = (x, y, duration) => ({ type: 'pointerMove', origin: 'viewport', duration, x, y });
  await mouse([move(from.x, from.y, 0), { type: 'pointerDown', button: 0 }, move(from.x + 12, from.y - 12, 100)]);
  const p = await to();
  await mouse([move(p.x, p.y, 100)]);
  if (cancel) {
    const keys = [
      { type: 'keyDown', value: Keys.Escape },
      { type: 'keyUp', value: Keys.Escape },
    ];
    await driver.cmd('POST', '/actions', { actions: [{ type: 'key', id: 'kbd', actions: keys }] });
  }
  await mouse([{ type: 'pointerUp', button: 0 }]);
  await driver.cmd('DELETE', '/actions');
}

/** Click the item `label` of the open menu. */
export async function chooseMenuItem(driver, label) {
  const p = await driver.executeAsync(async (text) => {
    // A menu moves into the window before its first frame, not at once.
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
    const item = [...document.querySelectorAll('.menu-popup .menu-item')].find(
      (e) => e.querySelector('.menu-label').textContent === text,
    );
    const r = item?.getBoundingClientRect();
    return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, label);
  if (!p) throw new Error(`no '${label}' in ${(await menuLabels(driver)).join(', ')}`);
  await pointer(driver, p.x, p.y, 0);
}
