// M3 acceptance (UI): New Project from a template, build with log sections and
// timings, Problems from a compile error with click-to-navigate, run in a
// terminal with the toolchain environment, assembly (Intel/AT&T, source
// mapping, "Save as GAS file"), preprocessed and object info views, x86 via
// MINGW32, a quick single-file NASM project and a Makefile project.
// Needs MSYS2 at C:\msys64 with UCRT64 and MINGW32 toolchains.
// (Every template is built and run by `cargo test -p opcode-build --test templates -- --ignored`.)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launch, waitUntil } from './harness.mjs';

const MSYS2 = 'C:\\msys64';
const HAVE =
  existsSync(join(MSYS2, 'ucrt64', 'bin', 'gcc.exe')) && existsSync(join(MSYS2, 'ucrt64', 'bin', 'cmake.exe'));
const HAVE_X86 = existsSync(join(MSYS2, 'mingw32', 'bin', 'gcc.exe'));

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
const attr = (d, sel, name) => d.execute((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name);
const text = (d, sel) => d.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), sel);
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
const setSetting = (d, key, value) => ipc(d, 'settings_set', { key, value });

async function validate(d, subsystem) {
  const reports = await ipc(d, 'toolchains_detect', {
    hints: { includeX86: subsystem === 'mingw32', searchDefaults: true },
  });
  const env = reports.find(
    (r) => r.environment.root?.toLowerCase() === MSYS2.toLowerCase() && r.environment.subsystem === subsystem,
  );
  assert.ok(env, `no MSYS2 ${subsystem} environment`);
  const r = await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [] } });
  assert.equal(
    r.config.status,
    'ready',
    JSON.stringify(r.results.filter((p) => p.state !== 'passed').map((p) => p.id)),
  );
}

/** Start a command and wait until the build finishes (status bar result). */
async function build(d, command = 'build.build') {
  await d.execute(() => document.querySelector('[data-build-result]')?.removeAttribute('data-build-result'));
  await d.fire(command);
  await waitUntil(async () => (await attr(d, '[data-build-result]', 'data-build-result')) !== null, {
    timeout: 180_000,
    interval: 300,
    message: `${command} did not finish`,
  });
  return attr(d, '[data-build-result]', 'data-build-result');
}

async function terminalText(d) {
  return text(d, '.xterm-rows');
}

describe('M3 build & run', { skip: !HAVE && 'no MSYS2 UCRT64 toolchain with CMake' }, () => {
  let app;
  let d;
  let projects;
  let main;
  const name = 'hello-m3';

  before(async () => {
    app = await launch((home) => mkdirSync(join(home, 'projects')));
    d = app.driver;
    projects = join(app.home, 'projects');
    await validate(d, 'ucrt64');
    await setSetting(d, 'build.architecture', 'x64');
  });
  after(async () => {
    await app?.close();
  });

  it('creates a project from the C console template in New Project', async () => {
    await d.run('project.new');
    await (await d.waitFor('[data-template="console-c"]', { timeout: 15000 })).click();
    await setInput(d, '[data-field="name"]', name);
    await setInput(d, '[data-field="location"]', projects);
    await (await d.$('[data-action="create"]')).click();
    main = join(projects, name, 'src', 'main.c');
    await waitUntil(() => existsSync(main), { timeout: 15000, message: 'project files not created' });
    for (const f of ['CMakeLists.txt', 'CMakePresets.json', 'opcode.project.json', 'README.md'])
      assert.ok(existsSync(join(projects, name, f)), f);
    const presets = readFileSync(join(projects, name, 'CMakePresets.json'), 'utf8');
    assert.ok(!presets.includes('msys64'), 'presets must not contain machine paths');
    await waitUntil(async () => (await ipc(d, 'build_info', {})).project?.kind === 'cmake', {
      timeout: 10000,
      message: 'folder not opened as a CMake project',
    });
    await d.waitFor('.monaco-editor', { timeout: 20000 });
  });

  it('New Project puts braces where format.braceStyle says', {
    skip: !existsSync(join(MSYS2, 'ucrt64', 'bin', 'clang-format.exe')) && 'clang-format not installed',
  }, async () => {
    const args = { id: 'console-c', name: 'braces', parent: projects, values: {} };
    await ipc(d, 'settings_set', { key: 'format.braceStyle', value: 'linux' });
    try {
      await ipc(d, 'templates_create', { args });
    } finally {
      await ipc(d, 'settings_set', { key: 'format.braceStyle', value: null });
    }
    assert.match(readFileSync(join(projects, 'braces', 'src', 'main.c'), 'utf8'), /int main\(.*\)\r?\n\{/);
    assert.match(readFileSync(main, 'utf8'), /int main\(.*\) \{/, 'attach keeps the template as written');
  });

  it('builds: configure + build sections, success, timings, compile_commands for clangd', async () => {
    assert.equal(await build(d), 'ok');
    const sections = await d.execute(() =>
      [...document.querySelectorAll('[data-section]')].map((s) => s.getAttribute('data-section')),
    );
    assert.ok(sections.includes('Configure'), `sections: ${sections}`);
    assert.ok(sections.includes(name), `a section for the target: ${sections}`);
    assert.ok(
      existsSync(join(projects, name, 'build', 'compile_commands.json')),
      'compile_commands.json published for clangd',
    );
    const info = await ipc(d, 'build_info', {});
    assert.equal(info.configured, true);
    assert.deepEqual(
      info.runProfiles.map((p) => p.target),
      [name],
    );
    assert.ok(info.targets.find((t) => t.name === name)?.output?.endsWith(`${name}.exe`));
    // Build Current File Only compiles just this translation unit.
    const one = await ipc(d, 'build_run', { args: { action: 'buildFile', file: main } });
    assert.equal(one.ok, true, JSON.stringify(one));
    // Slowest files map object files back to sources.
    const all = await ipc(d, 'build_run', { args: { action: 'rebuild' } });
    assert.ok(
      all.timings.some((t) => t.source?.toLowerCase() === main.toLowerCase()),
      JSON.stringify(all.timings),
    );
  });

  it('runs the program in a terminal with the toolchain environment', async () => {
    await d.fire('build.runWithoutBuilding');
    await waitUntil(async () => (await terminalText(d)).includes(`Hello from ${name}!`), {
      timeout: 20000,
      message: 'program output did not appear in the terminal',
    });
  });

  it('failure path: a compile error goes to Problems and the log line opens the source line', async () => {
    const good = readFileSync(main, 'utf8');
    // The build saves open editors first: wait until the editor has reloaded
    // each change, or it writes its older text back (slow CI runners).
    const editorHas = (yes) =>
      waitUntil(
        async () =>
          (await d.execute(() => document.querySelector('.monaco-editor .view-lines')?.textContent ?? '')).includes(
            'undefined_function',
          ) === yes,
        { timeout: 10000, message: `the editor did not reload main.c (${yes ? 'with' : 'without'} the error)` },
      );
    writeFileSync(main, good.replace('return EXIT_SUCCESS;', 'undefined_function(42);\n    return EXIT_SUCCESS'));
    try {
      await editorHas(true);
      assert.equal(await build(d), 'failed');
      const problems = await d.execute(() =>
        [...document.querySelectorAll('.problem')].map((e) => e.textContent ?? '').join('\n'),
      );
      await d.run('workbench.showProblems');
      await waitUntil(async () => (await text(d, '.problems-panel')).includes('undefined_function'), {
        message: `Problems did not list the error (${problems})`,
      });
      // The matched log line links to the file and line.
      await d.run('build.showLog');
      // Notifications (e.g. "clangd is not available" where it is missing, as
      // on CI) can cover the log's lines.
      await d.run('notifications.clearAll');
      const link = await d.waitFor('.bl-link.bl-error');
      await link.click();
      await waitUntil(async () => (await text(d, '.sb-item')).includes('Ln 8'), {
        message: 'the editor did not jump to the error line',
      });
    } finally {
      // Restored even when a step above fails: the next tests build main.c.
      writeFileSync(main, good);
    }
    await editorHas(false);
    assert.equal(await build(d), 'ok');
  });

  it('assembly view: Intel and AT&T, then "Save as GAS file" produces an assemblable .s', async () => {
    await d.run('file.open', { path: main });
    await d.run('build.viewAssembly');
    await waitUntil(async () => (await text(d, '.code-view .view-lines')).includes('intel_syntax'), {
      timeout: 30000,
      message: 'Intel assembly did not appear',
    });
    const r = await ipc(d, 'build_view', { args: { file: main, kind: 'asmAtt' } });
    assert.ok(r.ok && r.text.includes('%rbp'), `AT&T output: ${JSON.stringify(r).slice(0, 2000)}`);
    assert.ok(r.map.lines.length > 0, 'source lines mapped');
    const out = join(projects, name, 'src', 'main_intel.s');
    const saved = await d.run('build.saveAssemblyAsGas', { path: out });
    assert.equal(saved, out);
    // The saved file is an ordinary GAS source: GCC assembles and links it.
    const exe = join(projects, name, 'from_s.exe');
    execFileSync(join(MSYS2, 'ucrt64', 'bin', 'gcc.exe'), [out, '-o', exe], {
      env: { ...process.env, PATH: `${join(MSYS2, 'ucrt64', 'bin')};${process.env.PATH}` },
    });
    const run = execFileSync(exe, [], {
      env: { ...process.env, PATH: `${join(MSYS2, 'ucrt64', 'bin')};${process.env.PATH}` },
    });
    assert.match(run.toString(), new RegExp(`Hello from ${name}!`));
  });

  it('preprocessed output and object info', async () => {
    const pre = await ipc(d, 'build_view', { args: { file: main, kind: 'preprocessed' } });
    assert.ok(pre.ok && /printf/.test(pre.text) && pre.text.length > 5000, 'preprocessed output');
    await d.run('build.viewObjectInfo');
    await waitUntil(async () => (await text(d, '.pe-view')).includes('.text'), {
      timeout: 20000,
      message: 'sections not shown',
    });
    const info = await ipc(d, 'build_info', {});
    const pe = await ipc(d, 'build_pe_info', { file: info.targets[0].output });
    assert.ok(
      pe.imports.some((i) => /kernel32/i.test(i.dll)),
      'imports',
    );
    assert.ok(
      pe.headers.some(([k, v]) => k === 'Magic' && v.includes('PE32+')),
      'x64 image',
    );
    assert.ok(
      pe.symbols.some((s) => s.name === 'main'),
      'symbols',
    );
  });

  it('failure path: x86 without a validated MINGW32 toolchain says what to do', async () => {
    await setSetting(d, 'build.architecture', 'x86');
    const r = await ipc(d, 'build_run', { args: { action: 'build' } });
    assert.equal(r.ok, false);
    assert.match(r.message, /No validated x86 toolchain/);
    await setSetting(d, 'build.architecture', 'x64');
  });

  it('x86: with MINGW32 validated, the same project builds a PE32 program', {
    skip: !HAVE_X86 && 'no MINGW32',
  }, async () => {
    await validate(d, 'mingw32');
    await setSetting(d, 'build.architecture', 'x86');
    const r = await ipc(d, 'build_run', { args: { action: 'build' } });
    assert.equal(r.ok, true, JSON.stringify(r));
    const info = await ipc(d, 'build_info', {});
    assert.equal(info.buildDir.toLowerCase(), join(projects, name, 'build', 'x86-debug').toLowerCase());
    const pe = await ipc(d, 'build_pe_info', { file: info.targets[0].output });
    assert.ok(
      pe.headers.some(([k, v]) => k === 'Magic' && v.includes('(PE32)')),
      'x86 image',
    );
    await setSetting(d, 'build.architecture', 'x64');
  });

  it('quick project: a single NASM file builds and runs without a project', async () => {
    const dir = join(app.home, 'single');
    mkdirSync(dir, { recursive: true });
    const asm = join(dir, 'hello.asm');
    writeFileSync(
      asm,
      'default rel\nextern puts\nglobal main\nsection .rdata\nmsg: db "quick NASM ok", 0\nsection .text\nmain:\n    sub rsp, 40\n    lea rcx, [msg]\n    call puts\n    xor eax, eax\n    add rsp, 40\n    ret\n',
    );
    await ipc(d, 'workspace_open', { path: dir });
    const r = await ipc(d, 'build_run', { args: { action: 'build', file: asm } });
    assert.equal(r.ok, true, JSON.stringify(r));
    const spec = await ipc(d, 'build_run_spec', { args: { file: asm } });
    const out = execFileSync(spec.program, { cwd: spec.cwd }).toString();
    assert.match(out, /quick NASM ok/);
    // Debug build: `opcode.exe --nasm-dwarf` added DWARF line tables (ADR-010).
    assert.ok(
      readFileSync(spec.program).includes('DWARF line tables generated by Opcode'),
      'the NASM program carries source-line debug info',
    );
    // A NASM syntax error is matched to the file and line.
    writeFileSync(asm, readFileSync(asm, 'utf8').replace('xor eax, eax', 'xor eax, eax, eax, eax'));
    const bad = await ipc(d, 'build_run', { args: { action: 'build', file: asm } });
    assert.equal(bad.ok, false);
    assert.ok(
      bad.problems.some((p) => p.source === 'nasm' && p.file.toLowerCase() === asm.toLowerCase() && p.line === 11),
      JSON.stringify(bad.problems),
    );
  });

  it('Makefile project: builds with mingw32-make and runs its profile', async () => {
    const dir = join(app.home, 'makeproj');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'main.c'), '#include <stdio.h>\nint main(void) { puts("make ok"); return 0; }\n');
    writeFileSync(
      join(dir, 'Makefile'),
      'app.exe: main.c\n\tgcc -g -O0 main.c -o app.exe\n\nclean:\n\t-del /q app.exe 2>nul\n',
    );
    writeFileSync(
      join(dir, 'opcode.project.json'),
      // biome-ignore lint/suspicious/noTemplateCurlyInString: an Opcode run-profile variable, not JS
      JSON.stringify({ run: [{ name: 'App', program: '${workspaceFolder}/app.exe' }] }),
    );
    await ipc(d, 'workspace_open', { path: dir });
    const info = await ipc(d, 'build_info', {});
    assert.equal(info.project.kind, 'makefile');
    const r = await ipc(d, 'build_run', { args: { action: 'build' } });
    assert.equal(r.ok, true, JSON.stringify(r));
    const spec = await ipc(d, 'build_run_spec', { args: {} });
    assert.match(execFileSync(spec.program).toString(), /make ok/);
  });
});
