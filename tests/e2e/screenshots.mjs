// Captures the screenshots in docs/images/ for the user guides
// (docs/USER_GUIDE.md, docs/USER_GUIDE.de.md). Drives the release app like
// the E2E suite does: a fresh profile, a real project from the mixed
// C++/NASM/GAS template, a real build and a real GDB session.
//
//   node tests/e2e/screenshots.mjs [shot-name ...]
//   OPCODE_SHOTS_LANG=de …    the German interface, into docs/images/de/
//
// With names, only those shots are written (the steps before them still run).
// Needs what the E2E suite needs plus MSYS2 UCRT64 with GCC, NASM, CMake,
// Ninja, GDB and clangd. The Claude shot uses the scripted stand-in
// (fake-claude.mjs) unless OPCODE_SHOTS_REAL_CLAUDE=1.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keys, launch, waitUntil, writeSettings } from './harness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LANG = process.env.OPCODE_SHOTS_LANG ?? 'en';
const OUT = resolve(HERE, '../../docs/images', LANG === 'en' ? '.' : LANG);
const FAKE = join(HERE, 'fake-claude.mjs');
// A neutral location: project paths are visible in the screenshots.
const PROJECTS = 'C:\\Projects';
const PROFILE = 'C:\\Opcode'; // shown where Opcode names its settings folder
const NAME = 'asm-demo';
const ONLY = new Set(process.argv.slice(2));

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setting = (d, key, value) => ipc(d, 'settings_set', { key, value });

async function shot(d, name, settle = 700, { toasts = false, element = null } = {}) {
  if (!toasts) await d.run('notifications.clearAll').catch(() => {});
  await sleep(settle);
  // Other toolchains found on this machine may live in the user profile: keep the name out of the docs.
  await d.execute((home) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const lower = home.toLowerCase();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.nodeValue.toLowerCase().indexOf(lower);
      if (at >= 0) n.nodeValue = `${n.nodeValue.slice(0, at)}C:\\Users\\<user>${n.nodeValue.slice(at + home.length)}`;
    }
  }, homedir());
  if (ONLY.size && !ONLY.has(name)) return;
  const png = element
    ? await d.cmd('GET', `/element/${(await d.$(element)).id}/screenshot`)
    : await d.cmd('GET', '/screenshot');
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(png, 'base64'));
  console.log(`  ${name}.png`);
}

/** A clean stage: Explorer on the left, the Build log below, no right dock. */
async function tidy(d) {
  await d.run('workbench.showExplorer');
  await d.run('build.showLog');
  if (await exists(d, '.dock-right')) await d.run('workbench.toggleAuxiliaryBar');
}

async function pressEscape(d) {
  await d.cmd('POST', '/actions', {
    actions: [
      {
        type: 'key',
        id: 'kbd',
        actions: [
          { type: 'keyDown', value: Keys.Escape },
          { type: 'keyUp', value: Keys.Escape },
        ],
      },
    ],
  });
  await d.cmd('DELETE', '/actions');
}

async function waitStatus(d, want, timeout = 120_000) {
  await waitUntil(async () => (await attr(d, '[data-debug-status]', 'data-debug-status')) === want, {
    timeout,
    interval: 200,
    message: `debug status never became ${want}`,
  });
}

async function step(d, command) {
  await d.execute(() => document.querySelector('[data-debug-status]')?.setAttribute('data-debug-status', 'running'));
  await d.fire(command);
  await waitStatus(d, 'stopped', 30_000);
  await sleep(600);
}

async function build(d, command = 'build.build') {
  await d.execute(() => document.querySelector('[data-build-result]')?.removeAttribute('data-build-result'));
  await d.fire(command);
  await waitUntil(async () => (await attr(d, '[data-build-result]', 'data-build-result')) !== null, {
    timeout: 300_000,
    interval: 300,
    message: `${command} did not finish`,
  });
  return attr(d, '[data-build-result]', 'data-build-result');
}

if (existsSync(PROFILE)) throw new Error(`${PROFILE} exists; remove it or change PROFILE`);
const createdProjects = !existsSync(PROJECTS);
mkdirSync(OUT, { recursive: true });
rmSync(join(PROJECTS, NAME), { recursive: true, force: true });
mkdirSync(PROJECTS, { recursive: true });

const real = process.env.OPCODE_SHOTS_REAL_CLAUDE === '1';
const app = await launch(
  (h) => {
    // First start: Toolchain Setup opens by itself, as for a new user.
    writeSettings(h, {
      'toolchains.showSetupOnStartup': true,
      'window.material': 'none',
      'ui.language': LANG,
      ...(real ? {} : { 'claude.launcher': [process.execPath, FAKE] }),
    });
  },
  { home: PROFILE },
);
const d = app.driver;
const root = join(PROJECTS, NAME);
const src = (f) => join(root, 'src', f);

try {
  await d.cmd('POST', '/window/rect', { width: 1440, height: 900 });

  // ── 1. Toolchain Setup ─────────────────────────────────────────────
  console.log('setup');
  await d.waitFor('.setup', { timeout: 15000 });
  await d.cmd('POST', '/window/rect', { width: 1440, height: 900 });
  const ucrt = '[data-env-id*="ucrt64" i]';
  await d.waitFor(ucrt, { timeout: 60000 });
  await click(d, ucrt);
  await waitUntil(async () => (await attr(d, '[data-tool="gcc"]', 'data-state')) === 'found', { timeout: 30000 });
  await shot(d, 'setup-detect');
  await click(d, '[data-action="validate"]');
  await waitUntil(async () => (await attr(d, '[data-result]', 'data-result')) !== null, {
    timeout: 300_000,
    interval: 1000,
    message: 'validation did not finish',
  });
  await d.execute(() => document.querySelector('.setup [data-result]')?.scrollIntoView({ block: 'end' }));
  await shot(d, 'setup-validated', 700, { toasts: true });
  await d.run('workbench.closeActiveEditor').catch(() => {});
  await d.cmd('POST', '/window/rect', { width: 1440, height: 900 });

  // ── 2. Welcome, menus ──────────────────────────────────────────────
  console.log('welcome');
  await d.run('workbench.showWelcome');
  await shot(d, 'welcome');
  await click(d, '.menubar-item[data-menu="build"]');
  await d.waitFor('.menu-popup', { timeout: 3000 });
  await shot(d, 'menus', 500);
  await pressEscape(d);
  await pressEscape(d);
  await d.run('workbench.closeActiveEditor'); // Welcome

  // ── 3. New Project ─────────────────────────────────────────────────
  console.log('new project');
  await d.run('project.new');
  await d.waitFor('.np-cats', { timeout: 15000 });
  await d.execute(() =>
    [...document.querySelectorAll('.np-cats button')].find((b) => b.textContent !== 'C/C++')?.click(),
  );
  await d.waitFor('[data-template="mixed-cpp-asm"]', { timeout: 15000 });
  await click(d, '[data-template="mixed-cpp-asm"]');
  await setInput(d, '[data-field="name"]', NAME);
  await setInput(d, '[data-field="location"]', PROJECTS);
  await shot(d, 'new-project');
  await click(d, '[data-action="create"]');
  await waitUntil(() => existsSync(src('main.cpp')), { timeout: 20000, message: 'project not created' });
  await waitUntil(async () => (await ipc(d, 'build_info', {})).project?.kind === 'cmake', { timeout: 20000 });

  // ── 4. Build ───────────────────────────────────────────────────────
  console.log('build');
  const result = await build(d);
  if (result !== 'ok') throw new Error(`build: ${result}`);
  await d.run('file.open', { path: src('main.cpp'), line: 16 });
  await d.waitFor('.monaco-editor', { timeout: 20000 });
  await d.run('build.showLog');
  await shot(d, 'build-log', 2500); // clangd needs a moment for semantic colours

  // ── 5. Editing ─────────────────────────────────────────────────────
  console.log('editing');
  await d.run('workbench.showExplorer');
  await d.run('file.open', { path: src('sum.asm'), line: 17 });
  await d.run('asmDocs.showDocs');
  await d.waitFor('.markdown-body', { timeout: 10000 });
  await waitUntil(
    async () => (await d.execute(() => document.querySelector('.markdown-body')?.textContent ?? '')).includes('ADD'),
    {
      timeout: 10000,
    },
  );
  await shot(d, 'asm-docs', 1200);
  await d.run('file.open', { path: src('sum.asm'), line: 20, column: 6 });
  await d.run('editor.action', { id: 'editor.action.showHover' });
  await waitUntil(
    async () => (await d.execute(() => document.querySelector('.monaco-hover')?.textContent ?? '')).length > 10,
    {
      timeout: 10000,
      message: 'no hover',
    },
  );
  await shot(d, 'asm-hover', 500);
  await pressEscape(d);

  // A compile error, for Problems.
  console.log('problems');
  writeFileSync(
    join(root, 'src', 'broken.c'),
    '#include <stdio.h>\n\nint main(void) {\n    int count = "three";\n    printf("%d\\n", count)\n    return 0;\n}\n',
  );
  await d.run('file.open', { path: src('broken.c'), line: 5 });
  await build(d, 'build.buildFile');
  await d.run('workbench.showProblems');
  await shot(d, 'problems', 2500);
  await d.run('workbench.closeActiveEditor');
  rmSync(src('broken.c'));
  await d.run('workbench.toggleAuxiliaryBar'); // the docs pane, back with the next asm shot
  await build(d);
  await d.run('build.showLog');

  // ── 6. Views ───────────────────────────────────────────────────────
  console.log('views');
  await d.run('file.open', { path: src('main.cpp') });
  await d.run('build.viewAssembly');
  await d.waitFor('.code-view, [data-code-view]', { timeout: 30000 }).catch(() => {});
  await shot(d, 'assembly-output', 2000);
  // Two outputs (the program and its tests): Object Info asks which one.
  await d.fire('build.viewObjectInfo');
  const pick = await d.waitFor('.palette-input', { timeout: 10000 });
  await pick.type(`${NAME}.exe`);
  await sleep(200);
  await pick.type(Keys.Enter);
  await waitUntil(
    async () => (await d.execute(() => document.querySelector('.pe-view')?.textContent ?? '')).includes('.text'),
    {
      timeout: 20000,
      message: 'object info',
    },
  );
  await shot(d, 'object-info', 1000);

  // ── 7. Debugging ───────────────────────────────────────────────────
  console.log('debugging');
  await d.run('file.open', { path: src('main.cpp'), line: 18 });
  await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 18 });
  await d.run('debug.setProgramArguments', { arguments: '--count 10' });
  await d.fire('debug.start');
  await waitStatus(d, 'stopped');
  await d.waitFor('.dbg-current-line', { timeout: 20000 }).catch(() => {});
  await shot(d, 'debug-stopped', 1500);
  await shot(d, 'debug-toolbar', 300, { element: '.toolbar-tray' });
  await step(d, 'debug.stepInto'); // into map_sum_nasm (sum.asm)
  await d.run('debug.showRegisters');
  await d.run('debug.toggleInstructionStepping');
  await step(d, 'debug.stepOver');
  await step(d, 'debug.stepOver');
  await shot(d, 'debug-registers', 1000);
  await d.run('debug.showDisassembly');
  await d.waitFor('[data-disassembly] .dis-insn.current', { timeout: 15000 }).catch(() => {});
  await shot(d, 'debug-disassembly', 1000);
  await d.run('debug.showMemory', { expression: '$rsp' });
  await d.waitFor('[data-memory] .mem-cell', { timeout: 15000 }).catch(() => {});
  await shot(d, 'debug-memory', 1000);
  await d.run('debug.showRawStack');
  await waitUntil(
    async () =>
      (await d.execute(() => document.querySelector('[data-raw-stack]')?.innerHTML ?? '')).includes('return address'),
    {
      timeout: 15000,
    },
  ).catch(() => {});
  await shot(d, 'debug-raw-stack', 1000);
  await d.run('debug.toggleInstructionStepping');
  await d.run('debug.stop');
  await d.run('debug.setProgramArguments', { arguments: '' });
  await sleep(1000);
  await d.run('workbench.closeActiveEditor').catch(() => {}); // Disassembly
  await tidy(d);
  await d.run('file.open', { path: src('main.cpp') });

  // ── 8. Packages ────────────────────────────────────────────────────
  console.log('packages');
  await d.run('packages.show');
  await waitUntil(() => exists(d, '[data-field="pkg-query"]'), { timeout: 10000 });
  await setInput(d, '[data-field="pkg-query"]', 'json');
  await waitUntil(() => exists(d, '[data-package]'), { timeout: 60000, message: 'no package results' });
  await shot(d, 'packages', 1500);
  await d.run('packages.showIncludePaths');
  await shot(d, 'include-paths', 2000);
  await d.run('workbench.closeActiveEditor').catch(() => {});

  // ── 9. Claude ──────────────────────────────────────────────────────
  console.log('claude');
  await tidy(d);
  await d.run('file.open', { path: src('sum.asm'), line: 29 });
  await d.run('claude.show');
  await d.fire('claude.newChat');
  const ask = await d.waitFor('.palette-input', { timeout: 10000 });
  await ask.type(
    'In two short paragraphs: what does map_sum_nasm in src/sum.asm do, and why does it save rbx, rsi, rdi and r12?',
  );
  await sleep(200);
  await ask.type(Keys.Enter);
  await d.waitFor('[data-transcript]', { timeout: 30000 });
  await waitUntil(async () => (await attr(d, '[data-session-status]', 'data-session-status')) === 'idle', {
    timeout: 240_000,
    interval: 500,
    message: 'Claude did not answer',
  }).catch(() => {});
  await shot(d, 'claude', 1500);

  // ── 10. Plugins ────────────────────────────────────────────────────
  console.log('plugins');
  await tidy(d);
  await d.run('workbench.showPlugins');
  await shot(d, 'plugins', 1000);
  await d.run('claude.newPlugin');
  await d.waitFor('[data-field="plugin-prompt"]', { timeout: 10000 });
  await sleep(300);
  await setInput(
    d,
    '[data-field="plugin-prompt"]',
    'A panel that shows the Windows x64 calling convention: argument registers, volatile and non-volatile registers, shadow space and stack alignment.',
  );
  for (let i = 0; i < 5; i++) {
    await setInput(d, '[data-field="plugin-name"]', 'calling-convention');
    if ((await d.execute(() => document.querySelector('[data-field="plugin-name"]')?.value)) === 'calling-convention')
      break;
    await sleep(300);
  }
  await shot(d, 'new-plugin', 600);
  await d.run('workbench.closeActiveEditor').catch(() => {});

  // ── 11. Appearance ─────────────────────────────────────────────────
  console.log('appearance');
  await tidy(d);
  await d.run('file.open', { path: src('sum.asm'), line: 29 });
  await d.fire('workbench.selectTheme');
  await d.waitFor('.palette-input', { timeout: 5000 });
  await shot(d, 'themes', 600);
  await pressEscape(d);
  await d.run('theme.edit');
  await shot(d, 'theme-editor', 1500);
  await d.run('workbench.closeActiveEditor').catch(() => {});
  await d.run('file.open', { path: src('sum.asm'), line: 29 });
  for (const [theme, name] of [
    ['opcode-light', 'theme-light'],
    ['high-contrast', 'theme-high-contrast'],
  ]) {
    await setting(d, 'workbench.colorTheme', theme);
    await shot(d, name, 1500);
  }
  await setting(d, 'workbench.colorTheme', 'opcode-dark');

  // ── 12. Keys, settings, terminal, search ───────────────────────────
  console.log('keys and settings');
  await tidy(d);
  await d.run('keybindings.open');
  await shot(d, 'keyboard-shortcuts', 1000);
  await d.run('workbench.closeActiveEditor').catch(() => {});
  await d.run('workbench.openSettings');
  await shot(d, 'settings', 1000);
  await d.run('workbench.closeActiveEditor').catch(() => {}); // Settings
  await d.run('workbench.showSearch');
  await setInput(d, '.search-form input', 'rsp');
  await d.run('file.open', { path: src('main.cpp') });
  // Run without debugging: the program runs in the terminal with the toolchain's DLLs on PATH.
  await d.fire('build.runWithoutBuilding');
  await waitUntil(
    async () =>
      (await d.execute(() => document.querySelector('.xterm-rows')?.textContent ?? '')).includes('scale_sum_gas'),
    {
      timeout: 30000,
      message: 'program output',
    },
  );
  await shot(d, 'terminal', 800);
} finally {
  await app.close();
  rmSync(root, { recursive: true, force: true });
  if (createdProjects) rmSync(PROJECTS, { recursive: true, force: true });
}
