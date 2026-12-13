// M4 acceptance (UI): the mixed C++/NASM/GAS template under GDB (DAP).
// Step by source line from C++ into NASM and GAS and back, step by
// instruction, watch registers change, edit memory and registers, see a
// correct call stack inside assembly functions, raw stack and disassembly
// views, a C++ exception thrown through NASM. Failure paths: a breakpoint
// that cannot bind, and a missing toolchain for the architecture.
// Needs MSYS2 UCRT64 with GCC, NASM, CMake, Ninja and GDB.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chooseMenuItem, Keys, launch, menuLabels, pointer, waitUntil } from './harness.mjs';

const HAVE = ['gcc', 'nasm', 'cmake', 'gdb'].every((t) => existsSync(`C:\\msys64\\ucrt64\\bin\\${t}.exe`));

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
const text = (d, sel) => d.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), sel);
const status = (d) => d.execute(() => document.querySelector('[data-debug-status]')?.getAttribute('data-debug-status'));
const frames = async (d) => {
  await d.run('debug.showCallStack');
  return d.execute(() => [...document.querySelectorAll('[data-frame]')].map((e) => e.getAttribute('data-frame')));
};

async function waitStatus(d, want, timeout = 120_000) {
  await waitUntil(async () => (await status(d)) === want, {
    timeout,
    interval: 200,
    message: `debug status never became ${want}`,
  });
}

/** Fire a stepping command and wait for the next stop (status goes running → stopped). */
async function step(d, command) {
  await d.execute(() => document.querySelector('[data-debug-status]')?.setAttribute('data-debug-status', 'running'));
  await d.fire(command);
  await waitStatus(d, 'stopped', 30_000);
  // Views refresh after the stop event.
  await new Promise((r) => setTimeout(r, 400));
}

/** Set up MSYS2, create a project from a template and open it; its folder. */
async function openNewProject(app, template, name) {
  const d = app.driver;
  const reports = await ipc(d, 'toolchains_detect', { hints: { searchDefaults: true } });
  const env = reports.find(
    (r) => r.environment.root?.toLowerCase() === 'c:\\msys64' && r.environment.subsystem === 'ucrt64',
  );
  const v = await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [] } });
  assert.equal(v.config.status, 'ready');
  const created = await ipc(d, 'templates_create', {
    args: { id: template, parent: join(app.home, 'projects'), name, values: {} },
  });
  await ipc(d, 'workspace_open', { path: created.root });
  await waitUntil(async () => (await ipc(d, 'build_info', {})).project?.kind === 'cmake', {
    message: 'project not opened',
  });
  return created.root;
}

/** The errors of the debugger in the Output. */
const debugErrors = async (d) => {
  await d.run('workbench.showOutput');
  return d.execute(() =>
    [...document.querySelectorAll('.out-line .out-msg')]
      .map((e) => e.textContent)
      .filter((t) => t.startsWith('debug:')),
  );
};

describe('M4 debugging', { skip: !HAVE && 'no MSYS2 UCRT64 toolchain with GDB' }, () => {
  let app;
  let d;
  let root;
  const src = (f) => join(root, 'src', f);

  before(async () => {
    app = await launch((home) => mkdirSync(join(home, 'projects')));
    d = app.driver;
    root = await openNewProject(app, 'mixed-cpp-asm', 'mixed');
    await d.run('file.open', { path: src('main.cpp'), line: 18 });
  });
  after(async () => {
    await d?.run('debug.stop').catch(() => {});
    await app?.close();
  });

  it('builds, starts GDB and stops at a C++ breakpoint', async () => {
    await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 18 });
    await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 500 }); // failure path: no code there
    // Program arguments from the toolbar replace the run profile's.
    await d.run('debug.setProgramArguments', { arguments: '--alpha "two words"' });
    assert.equal(
      await d.execute(() => document.querySelector('[data-action="program-args"]').value),
      '--alpha "two words"',
    );
    await d.fire('debug.start');
    await waitStatus(d, 'stopped');
    await waitUntil(async () => (await frames(d))[0] === 'main', { message: 'call stack does not show main' });
    assert.ok(await d.execute(() => !!document.querySelector('[data-debug-toolbar="stopped"]')), 'debug toolbar');
    await waitUntil(async () => d.execute(() => !!document.querySelector('.dbg-current-line')), {
      message: 'execution line in the editor',
    });
  });

  it('the debug toolbar has the controls, enabled while stopped', async () => {
    const state = await d.execute(() =>
      Object.fromEntries(
        [...document.querySelectorAll('.toolbar-tray [data-action]')].map((b) => [
          b.getAttribute('data-action'),
          !b.disabled,
        ]),
      ),
    );
    for (const a of ['continue', 'stop', 'restart', 'step-over', 'step-into', 'step-out', 'run-to-cursor'])
      assert.equal(state[a], true, `${a} enabled`);
    assert.equal(state.pause, false, 'pause disabled while stopped');
    assert.equal(state['program-args'], true, 'program arguments field');
  });

  it('the editor context menu sets and clears a breakpoint; Run to Cursor is there while stopped', async () => {
    const breakpoints = () =>
      d.execute(() => document.querySelectorAll('.editor-view .dbg-glyph[class*="dbg-bp"]').length);
    const onLine = async () => {
      // Two lines below the one it is stopped at.
      const p = await d.execute(() => {
        const r = document.querySelector('.editor-view .dbg-current-line').getBoundingClientRect();
        const t = document.querySelector('.editor-view .view-lines').getBoundingClientRect();
        return { x: Math.round(t.left + 60), y: Math.round(r.top + r.height * 2.5) };
      });
      await pointer(d, p.x, p.y, 2);
      await waitUntil(async () => (await menuLabels(d)).length > 0, { timeout: 5000, message: 'no context menu' });
    };
    await onLine();
    const labels = await menuLabels(d);
    for (const l of ['Toggle Breakpoint', 'Run to Cursor', 'Set Next Statement', 'View Assembly Output'])
      assert.ok(labels.includes(l), `${l} in ${labels.join(', ')}`);
    const before = await breakpoints();
    await chooseMenuItem(d, 'Toggle Breakpoint');
    await waitUntil(async () => (await breakpoints()) === before + 1, { message: 'no breakpoint was set' });
    await onLine();
    await chooseMenuItem(d, 'Toggle Breakpoint');
    await waitUntil(async () => (await breakpoints()) === before, { message: 'the breakpoint is still there' });
  });

  it('debugs in its own window layout: the debug windows next to the Output, which stays visible', async () => {
    const showing = await d.execute(() =>
      [...document.querySelectorAll('.dock-group')].map((g) => ({
        group: g.getAttribute('data-group'),
        active: g.querySelector('.dock-tab.active')?.getAttribute('data-panel'),
      })),
    );
    const active = showing.map((g) => g.active);
    for (const id of ['variables', 'callstack', 'registers', 'debug-console'])
      assert.ok(active.includes(id), `${id} showing (${JSON.stringify(showing)})`);
    // The Output group keeps its own tab (Output or the Build log), not a debug window.
    const output = showing.find((g) => g.group === 'bottom.output');
    assert.ok(
      output && ['output', 'build-log', 'problems', 'terminal'].includes(output.active),
      'output group visible',
    );
    assert.match(await d.execute(() => document.querySelector('.tb-mode')?.textContent ?? ''), /Debugging/);
  });

  it('shows the program output in the Debug Console while it is stopped, not only at its end', async () => {
    // Lines 16-17 printf before the breakpoint on line 18. GDB reads the
    // output from a pipe, which the C runtime would buffer until exit.
    await waitUntil(async () => /sum_i64_nasm\(1\.\.10\)\s+= 55/.test(await text(d, '[data-debug-console]')), {
      timeout: 5000,
      message: 'the output before the breakpoint is not in the Debug Console',
    });
  });

  it('passes the program arguments from the toolbar to the program', async () => {
    const r = await ipc(d, 'debug_request', {
      command: 'evaluate',
      args: { expression: 'print (*((char***(*)(void))__p___argv)())[2]', context: 'repl' },
    });
    assert.match(r.result, /"two words"/);
    await d.run('debug.showConsole');
    assert.match(await text(d, '[data-debug-console]'), /Arguments: --alpha "two words"/);
  });

  it('failure path: a breakpoint without code stays unbound and says so', async () => {
    await d.run('debug.showBreakpoints');
    await waitUntil(
      async () => d.execute(() => !!document.querySelector('[data-bp="main.cpp:500"] .dbg-bp-unverified')),
      { message: 'the breakpoint on line 500 is not shown as unbound' },
    );
    assert.ok(
      await d.execute(() => !document.querySelector('[data-bp="main.cpp:18"] .dbg-bp-unverified')),
      'line 18 is bound',
    );
  });

  it('binds a breakpoint set in a file opened through a link to the project folder', async () => {
    // F:\src -> E:\src: the debug info names the real path. A junction needs no admin rights.
    const link = join(app.home, 'linked');
    symlinkSync(root, link, 'junction');
    const viaLink = join(link, 'src', 'main.cpp');
    await d.run('debug.toggleBreakpoint', { path: viaLink, line: 19 });
    await d.run('debug.showBreakpoints');
    await waitUntil(
      async () =>
        d.execute(() => document.querySelector('[data-bp="main.cpp:19"]')?.getAttribute('data-verified') === 'true'),
      { message: 'the breakpoint set through the link never bound' },
    );
    await d.run('debug.toggleBreakpoint', { path: viaLink, line: 19 });
  });

  it('steps by source line from C++ into NASM; the call stack is correct inside it', async () => {
    await step(d, 'debug.stepInto');
    const top = (await frames(d)).slice(0, 2);
    if (top[0] !== 'map_sum_nasm') {
      // What GDB skips and where it stopped (the paths the compiler recorded).
      const gdb = async (c) =>
        (await ipc(d, 'debug_request', { command: 'evaluate', args: { expression: c, context: 'repl' } })).result;
      assert.fail(`stopped in ${top.join(' <- ')}\n${await gdb('info skip')}\n${await gdb('info source')}`);
    }
    assert.deepEqual(top, ['map_sum_nasm', 'main']);
    const loc = await text(d, '[data-frame="map_sum_nasm"] .dbg-frame-loc');
    assert.match(loc, /^sum\.asm:\d+$/);
    await waitUntil(
      async () => (await text(d, '.tab.active, [role="tab"][aria-selected="true"]')).includes('sum.asm'),
      {
        message: 'sum.asm not shown in the editor',
      },
    );
    // map_sum_nasm has unwind data (.pdata): no warning on its frame.
    assert.ok(await d.execute(() => !document.querySelector('[data-frame="map_sum_nasm"] [data-unwind-warning]')));
  });

  it('steps by instruction and highlights the registers that changed', async () => {
    await d.run('debug.showRegisters');
    await d.run('debug.toggleInstructionStepping');
    await step(d, 'debug.stepOver'); // push rbx
    await waitUntil(async () => d.execute(() => !!document.querySelector('.reg-row.changed[data-reg="rsp"]')), {
      message: 'rsp not highlighted after push',
    });
    assert.ok(await d.execute(() => !!document.querySelector('.reg-row.changed[data-reg="rip"]')));
    // RFLAGS decoded per flag; SIMD lanes.
    assert.ok(await d.execute(() => document.querySelectorAll('[data-reg="eflags"] .reg-flag').length >= 9));
    assert.ok(
      await d.execute(() => document.querySelectorAll('[data-reg="xmm0"] .reg-lane').length === 4),
      'xmm0 as 4 floats',
    );
  });

  it('edits a register and memory', async () => {
    await ipc(d, 'debug_request', { command: 'opcode/setRegister', args: { name: 'rax', value: '0x4242' } });
    const regs = await ipc(d, 'debug_request', { command: 'opcode/registers', args: {} });
    const rax = regs.groups[0].registers.find((r) => r.name === 'rax');
    assert.equal(rax.value, '0x0000000000004242');
    await d.run('debug.showMemory', { expression: '$rsp' });
    await waitUntil(async () => (await text(d, '[data-region]')).includes('thread stack'), {
      message: 'memory region',
    });
    const rsp = regs.groups[0].registers.find((r) => r.name === 'rsp').value;
    await ipc(d, 'debug_request', {
      command: 'writeMemory',
      args: { memoryReference: rsp, offset: 200, data: 'q83vzQ==' },
    });
    const back = await ipc(d, 'debug_request', {
      command: 'readMemory',
      args: { memoryReference: rsp, offset: 200, count: 4 },
    });
    assert.equal(back.data, 'q83vzQ==');
    await d.run('debug.showMemory', { expression: `${rsp}` });
    await waitUntil(async () => (await text(d, '[data-memory] .mem-cell[data-offset="200"]')) === 'ab', {
      message: 'the memory view does not show the edited byte',
    });
  });

  it('shows the raw stack (return address, shadow space) and the disassembly in Intel and AT&T', async () => {
    await d.run('debug.showRawStack');
    await waitUntil(async () => (await text(d, '[data-raw-stack]')).includes('return address of map_sum_nasm'), {
      message: 'raw stack annotations',
    });
    await d.run('debug.showDisassembly');
    await waitUntil(async () => d.execute(() => !!document.querySelector('[data-disassembly] .dis-insn.current')), {
      timeout: 15000,
      message: 'current instruction',
    }).catch(async (e) => {
      console.log('DIS', (await text(d, '[data-disassembly]')).slice(0, 600));
      console.log(
        'ROWS',
        await d.execute(() =>
          [...document.querySelectorAll('[data-disassembly] .dis-insn')]
            .slice(0, 3)
            .map((r) => r.getAttribute('data-address')),
        ),
      );
      console.log(
        'PC',
        await d.execute(() => document.querySelector('.dbg-frame.selected .dbg-frame-loc')?.textContent),
      );
      throw e;
    });
    assert.ok(!(await text(d, '[data-disassembly] .dis-text')).includes('%'), 'Intel syntax');
    assert.match(await text(d, '[data-disassembly] .dis-source'), /sum\.asm:\d+/, 'source interleaved');
    await d.execute(() =>
      [...document.querySelectorAll('[data-disassembly] .cv-seg button')]
        .find((b) => b.textContent === 'AT&T')
        ?.click(),
    );
    await waitUntil(async () => (await text(d, '[data-disassembly] .dis-text')).includes('%'), {
      message: 'AT&T syntax',
    });
    await d.execute(() =>
      [...document.querySelectorAll('[data-disassembly] .cv-seg button')]
        .find((b) => b.textContent === 'Intel')
        ?.click(),
    );
  });

  it('steps out to C++, then into GAS through a breakpoint in dot.S, and back', async () => {
    await d.run('debug.toggleInstructionStepping');
    await step(d, 'debug.stepOut');
    assert.equal((await frames(d))[0], 'main');
    await d.run('debug.toggleBreakpoint', { path: src('dot.S'), line: 13 });
    await step(d, 'debug.continue');
    assert.deepEqual((await frames(d)).slice(0, 2), ['dot_i32_gas', 'main']);
    assert.match(await text(d, '[data-frame="dot_i32_gas"] .dbg-frame-loc'), /^dot\.S:13$/);
    await step(d, 'debug.stepOver');
    assert.match(await text(d, '[data-frame="dot_i32_gas"] .dbg-frame-loc'), /^dot\.S:14$/);
    await step(d, 'debug.stepOut');
    assert.equal((await frames(d))[0], 'main');
  });

  it('runs to the end and shows the program output in the Debug Console', async () => {
    await d.run('debug.toggleBreakpoint', { path: src('dot.S'), line: 13 });
    // Step past the end of main into the C runtime: its sources (crtexe.c)
    // are not on this machine. No error; the Disassembly shows the place.
    await d.run('notifications.clearAll').catch(() => {});
    await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 21 });
    await step(d, 'debug.continue');
    await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 21 });
    for (let i = 0; i < 3 && (await frames(d))[0] === 'main'; i++) await step(d, 'debug.stepOver');
    const top = (await frames(d))[0];
    console.log(`  after main: ${top}`);
    if (top !== 'main') {
      await new Promise((r) => setTimeout(r, 800));
      const toasts = await text(d, '.toast, .notification, [role="alert"]');
      assert.doesNotMatch(toasts, /Cannot open/, 'no error for a missing runtime source');
      // Whether the runtime's frame names a source file depends on how the
      // MinGW runtime was built: one that names a missing file gets a note in
      // the Debug Console, one without line info shows only an address (as
      // on CI). Either way the Disassembly shows the place.
      const loc = await text(d, `[data-frame="${top}"] .dbg-frame-loc`);
      if (/:\d+$/.test(loc)) {
        await d.run('debug.showConsole');
        assert.match(await text(d, '[data-debug-console]'), /Source not available: .*crt/i);
      } else {
        assert.match(loc, /^0x[0-9a-f]+$/i, `frame location ${loc}`);
        assert.match(await text(d, '[data-disassembly] .cv-title'), new RegExp(top));
      }
    }
    await d.fire('debug.continue');
    await waitStatus(d, 'terminated', 30_000);
    // Back in the normal layout, the Debug Console stays in front with the output.
    await waitUntil(
      async () =>
        d.execute(
          () =>
            document.querySelector('[data-group="bottom.output"] .dock-tab.active')?.getAttribute('data-panel') ===
            'debug-console',
        ),
      { message: 'the Debug Console is not shown after the program ended' },
    );
    const out = await text(d, '[data-debug-console]');
    assert.match(out, /map_sum_nasm\(1\.\.10, square\) = 385/);
    assert.match(out, /Program exited with code 0/);
  });

  it('a C++ exception thrown through NASM stops with the NASM frame in the call stack', async () => {
    // A session left over from a failed test would take debug.start as Continue.
    if (!['terminated', 'idle', ''].includes((await status(d)) ?? '')) {
      await d.run('debug.stop');
      await waitStatus(d, 'terminated', 15_000);
    }
    await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 18 });
    await d.run('debug.toggleBreakpoint', { path: src('main.cpp'), line: 500 });
    await d.run('debug.showBreakpoints');
    await d.execute(() => {
      const box = [...document.querySelectorAll('.dbg-check')]
        .find((l) => l.textContent.includes('when thrown'))
        ?.querySelector('input');
      if (box && !box.checked) box.click();
    });
    // Pick the "Unit tests" run profile.
    await d.fire('build.selectRunProfile');
    const input = await d.waitFor('.palette-input', { timeout: 5000 });
    await input.type('Unit tests');
    await input.type(Keys.Enter);
    await waitUntil(
      async () =>
        (await d.execute(() => document.querySelector('[data-run-profile]')?.getAttribute('data-run-profile'))) ===
        'Unit tests',
      {
        message: 'run profile not selected',
      },
    );
    await d.fire('debug.start');
    await waitStatus(d, 'stopped');
    const f = await frames(d);
    const i = (n) => f.findIndex((x) => x.includes(n));
    assert.ok(
      i('throw_on_seven') >= 0 && i('throw_on_seven') < i('map_sum_nasm') && i('map_sum_nasm') < i('main'),
      `call stack: ${f}`,
    );
    await d.run('debug.stop');
    await waitStatus(d, 'terminated', 15_000);
  });

  it("a profile's `before` program (a server before its client) starts first, once", async () => {
    // A long-running helper stands in for the server.
    const file = join(root, 'opcode.project.json');
    const pf = JSON.parse(readFileSync(file, 'utf8'));
    pf.run = [
      ...pf.run,
      { name: 'Helper', program: 'C:/Windows/System32/ping.exe', args: ['-n', '120', '127.0.0.1'] },
      { name: 'Client', target: 'mixed', before: 'Helper' },
    ];
    writeFileSync(file, JSON.stringify(pf, null, 2));
    await d.fire('build.selectRunProfile');
    const input = await d.waitFor('.palette-input', { timeout: 5000 });
    await input.type('Client');
    await input.type(Keys.Enter);
    await waitUntil(
      async () =>
        (await d.execute(() => document.querySelector('[data-run-profile]')?.getAttribute('data-run-profile'))) ===
        'Client',
      { message: 'run profile not selected' },
    );
    const helpers = () =>
      d.execute(
        () =>
          [...document.querySelectorAll('.terminal-tab')].filter(
            (t) => t.textContent.endsWith('Helper') && !t.classList.contains('exited'),
          ).length,
      );
    for (const want of [/Started Helper first/, /Helper is already running/]) {
      await d.fire('debug.startAtMain');
      await waitStatus(d, 'stopped');
      assert.deepEqual((await frames(d))[0], 'main');
      await d.run('debug.showConsole');
      assert.match(await text(d, '[data-debug-console]'), want);
      await d.run('workbench.revealPanel', { panel: 'terminal' });
      assert.equal(await helpers(), 1, 'one Helper terminal');
      await d.run('debug.stop');
      await waitStatus(d, 'terminated', 15_000);
    }
  });

  it('failure path: debugging x86 without a validated MINGW32 toolchain explains what to do', async () => {
    await ipc(d, 'settings_set', { key: 'build.architecture', value: 'x86' });
    await assert.rejects(ipc(d, 'debug_start', { args: {} }), /No validated x86 toolchain/);
    await ipc(d, 'settings_set', { key: 'build.architecture', value: 'x64' });
  });
});

// The program's output as a console shows it: at once, also without a newline
// (GDB passes on whole lines only), with \b and \r, and in UTF-8.
const OUTPUT_C = `#include <stdio.h>
#include <windows.h>

int main(void)
{
  printf("Hello from app!\\n");
  for (int y = 1; y <= 5; y++) {
    printf("%i", y);
    Sleep(20);
  }
  Sleep(20);
  for (int x = 3; x >= 1; x--) {
    printf("\\b \\b");
    fflush(stdout);
    Sleep(20);
  }
  Sleep(20);
  printf("\\nGr\xfc\xdfe \xc1\\n");
  for (int i = 8; i <= 10; i++)
    printf("\\rprogress %d%%", i);
  fprintf(stderr, "\\nno newline at the end");
  return 0;
}
`;

// A call that takes a while to step over, then a loop to stop in.
const SLOW_STEP_C = `#include <stdio.h>
#include <windows.h>

static void slow(void)
{
  for (int y = 1; y <= 10; y++) {
    printf("%i", y % 10);
    Sleep(150);
  }
}

int main(void)
{
  slow();
  printf("\\n");
  for (int i = 0; i < 10; i++)
    printf("%i", i);
  return 0;
}
`;

const VARIABLES_C = `#include <stdio.h>

struct point { int x; int y; };

int main(void)
{
  struct point p = {0, 0};
  for (int i = 0; i < 10; i++) {
    p.x = i;
    p.y = i * 10;
    printf("%i", p.y);
  }
  return 0;
}
`;

describe('M4 program output while debugging', { skip: !HAVE && 'no MSYS2 UCRT64 toolchain with GDB' }, () => {
  let app;
  let d;
  let main;
  /** The console's lines after the "Starting…" line, without GDB's about threads
   *  (Windows starts and ends some in every program, at any time). */
  const output = async () =>
    (await text(d, '.dbg-console-body'))
      .split('\n')
      .slice(1)
      .filter((l) => !/^\[(New )?Thread /.test(l));

  before(async () => {
    app = await launch((home) => mkdirSync(join(home, 'projects')));
    d = app.driver;
    main = join(await openNewProject(app, 'console-c', 'app'), 'src', 'main.c');
    writeFileSync(main, OUTPUT_C);
    await d.run('file.open', { path: main, line: 9 });
  });
  after(async () => {
    await d?.run('debug.stop').catch(() => {});
    await app?.close();
  });

  it('shows text without a newline at each stop in a loop', async () => {
    await d.run('debug.toggleBreakpoint', { path: main, line: 9 }); // after the printf
    await d.fire('debug.start');
    await waitStatus(d, 'stopped');
    for (const digits of ['1', '12', '123']) {
      await waitUntil(async () => (await output()).join('|') === `Hello from app!|${digits}`, {
        timeout: 5000,
        message: `not "${digits}" in the Debug Console`,
      });
      if (digits !== '123') await step(d, 'debug.continue');
    }
  });

  it('erases with \\b, overwrites with \\r, and reads UTF-8', async () => {
    await d.run('debug.toggleBreakpoint', { path: main, line: 9 });
    await d.run('debug.toggleBreakpoint', { path: main, line: 17 }); // after erasing
    await step(d, 'debug.continue');
    await waitUntil(async () => (await output())[1]?.trimEnd() === '12', {
      timeout: 5000,
      message: 'three of the five digits are not erased',
    });
  });

  it('shows the last output, without a newline, before the exit code', async () => {
    await d.fire('debug.continue');
    await waitStatus(d, 'terminated', 30_000);
    const out = (await output()).map((l) => l.trimEnd()).filter((l) => l);
    assert.deepEqual(out, [
      'Hello from app!',
      '12',
      'Gr\xfc\xdfe \xc1',
      'progress 10%',
      'no newline at the end',
      'Program exited with code 0.',
    ]);
  });

  it('keys pressed during a long step change nothing, and the step ends where it should', async () => {
    writeFileSync(main, SLOW_STEP_C);
    // Line 17 has its breakpoint from the tests above: the printf in the loop.
    await d.run('debug.toggleBreakpoint', { path: main, line: 14 });
    await d.run('notifications.clearAll').catch(() => {});
    await d.fire('debug.start');
    await waitStatus(d, 'stopped');
    const at = async () =>
      d.execute(() => document.querySelector('[data-frame="main"] .dbg-frame-loc')?.textContent ?? '');
    await d.run('debug.showCallStack');
    await waitUntil(async () => (await at()) === 'main.c:14', { message: 'not at line 14' });

    await d.fire('debug.stepOver'); // over slow(): more than a second
    await waitStatus(d, 'running', 5000);
    for (const key of ['debug.stepOver', 'debug.continue', 'debug.stepInto']) {
      await d.fire(key);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(await status(d), 'running', `${key} while the program runs`);
    }
    await waitStatus(d, 'stopped', 15_000);
    await waitUntil(async () => (await at()) === 'main.c:15', { timeout: 5000, message: 'line 15 is not shown' });
    assert.doesNotMatch(await text(d, '.toast, .notification, [role="alert"]'), /failed|notStopped/);
    assert.equal((await output()).join('|'), '1234567890');

    // Continue as soon as it stops, before the views have their data.
    await d.execute(() => {
      let left = 6;
      new MutationObserver((_, o) => {
        if (document.querySelector('[data-debug-status]')?.getAttribute('data-debug-status') !== 'stopped') return;
        if (--left < 0) return o.disconnect();
        window.__TAURI_INTERNALS__.invoke('commands_execute', { id: 'debug.continue', args: null });
      }).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['data-debug-status'] });
    });
    await d.fire('debug.continue');
    await waitUntil(async () => (await output()).join('|') === '1234567890|012345', {
      timeout: 15_000,
      message: 'the loop did not go on',
    });
    await waitUntil(
      async () =>
        (await status(d)) === 'stopped' &&
        (await at()) === 'main.c:17' &&
        (await d.execute(() => document.querySelectorAll('.editor-view .dbg-current-line').length)) === 1,
      { timeout: 5000, message: 'the stop after fast Continues is not shown' },
    );
    await d.run('debug.stop');
    await waitStatus(d, 'terminated', 15_000);
  });

  it('the Variables window follows the program, keeps what is open, and nothing fails', async () => {
    writeFileSync(main, VARIABLES_C);
    await d.run('debug.toggleBreakpoint', { path: main, line: 14 }); // off
    await d.run('debug.toggleBreakpoint', { path: main, line: 17 }); // off
    await d.run('debug.toggleBreakpoint', { path: main, line: 11 });
    await d.run('debug.showVariables');
    await d.fire('debug.start');
    await waitStatus(d, 'stopped');
    const vars = () =>
      d.execute(() =>
        [...document.querySelectorAll('[data-var]')].map(
          (e) => `${e.getAttribute('data-var')}=${e.querySelector('.dbg-var-value').textContent}`,
        ),
      );
    const shows = (want, message) =>
      waitUntil(
        async () => {
          const v = await vars();
          return want.every((w) => v.includes(w));
        },
        { timeout: 5000, message },
      );
    const toggle = (name) => d.execute((n) => document.querySelector(`[data-var="${n}"] .dbg-twisty`).click(), name);

    await shows(['Locals=', 'i=0'], 'the locals are not open from the start');
    assert.ok(!(await vars()).some((v) => v.startsWith('rip=')), 'the registers are closed');
    await toggle('p');
    await shows(['x=0', 'y=0'], 'the struct did not open');
    // The rows stay the same elements: no flicker, and the window does not scroll away.
    await d.execute(() => document.querySelector('[data-var="x"]').setAttribute('data-kept', ''));
    for (const i of [1, 2, 3]) {
      await step(d, 'debug.continue');
      await shows([`i=${i}`, `x=${i}`, `y=${i * 10}`], `wrong or no values in round ${i}: ${await vars()}`);
    }
    assert.ok(await d.execute(() => !!document.querySelector('[data-var="x"][data-kept]')), 'the rows were replaced');
    await toggle('Locals');
    await step(d, 'debug.continue');
    assert.ok(!(await vars()).some((v) => v.startsWith('i=')), 'Locals stays closed');
    await toggle('Locals');
    await shows(['i=4', 'x=4', 'y=40'], 'Locals did not open again as it was');

    assert.deepEqual(await debugErrors(d), []);
    await d.run('debug.stop');
    await waitStatus(d, 'terminated', 15_000);
  });
});
