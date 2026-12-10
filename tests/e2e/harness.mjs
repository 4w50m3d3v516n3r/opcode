// Starts tauri-driver + the release app in an isolated OPCODE_HOME and returns a
// WebDriver session. Requires: target/release/opcode.exe (npm run build:nobundle),
// tauri-driver (cargo install tauri-driver), msedgedriver (Get-EdgeDriver.ps1).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keys, WebDriver, waitUntil } from './webdriver.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
export const APP = process.env.OPCODE_E2E_APP ?? join(repo, 'target/release/opcode.exe');
const DRIVER = join(here, '.drivers/msedgedriver.exe');
const TAURI_DRIVER = process.env.TAURI_DRIVER ?? join(homedir(), '.cargo/bin/tauri-driver.exe');
const PORT = 4444;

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
  const home = fixedHome ?? mkdtempSync(join(tmpdir(), 'opcode-e2e-'));
  // Fresh profiles would open Toolchain Setup over the Welcome page; suites opt in.
  writeSettings(home, { 'toolchains.showSetupOnStartup': false });
  prepare?.(home);
  args = typeof args === 'function' ? args(home) : args;
  const env = { ...process.env, OPCODE_HOME: home, OPCODE_BUNDLED_PLUGINS: join(repo, 'plugins') };
  // OPCODE_E2E_LOGS (CI): tauri-driver's and msedgedriver's output, one file per launch.
  const logs = process.env.OPCODE_E2E_LOGS;
  let stdio = 'ignore';
  let native = DRIVER;
  if (logs) {
    mkdirSync(logs, { recursive: true });
    const stamp = Date.now();
    const fd = openSync(join(logs, `tauri-driver-${stamp}.log`), 'a');
    stdio = ['ignore', fd, fd];
    // tauri-driver passes msedgedriver only its port: a wrapper adds the log.
    native = join(logs, `msedgedriver-${stamp}.cmd`);
    writeFileSync(native, `@"${DRIVER}" %* --verbose "--log-path=${join(logs, `msedgedriver-${stamp}.log`)}"\r\n`);
  }
  const driverProc = spawn(TAURI_DRIVER, ['--port', String(PORT), '--native-driver', native], { env, stdio });
  const base = `http://127.0.0.1:${PORT}`;
  let driver;
  const close = async () => {
    await driver?.close();
    driverProc.kill();
    await new Promise((r) => setTimeout(r, 300));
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
    await driver.waitFor('.titlebar', { timeout: 15000 });
  } catch (e) {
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
