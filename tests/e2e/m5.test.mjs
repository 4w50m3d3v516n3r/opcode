// M5 acceptance (UI): packages. Essentials in New Project (Boost + ASIO with
// one click, built and run), MSYS2 search → install → CMake diff → build,
// a vcpkg port (magic_enum, which MSYS2 lacks) through manifest mode, the
// Include Paths & Libraries view with a manual include, the asm registry
// (opcode-nasm-win64, NASMX, opcode-gas-win64) wired into CMake automatically,
// restore, GitHub search, and failure paths (stale preview, bad SHA-256).
//
// Needs MSYS2 at C:\msys64 (UCRT64 with CMake and NASM) and network access for
// MSYS2/NASMX downloads. The vcpkg test needs vcpkg in %LOCALAPPDATA%\Opcode\vcpkg.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Keys, launch, waitUntil } from './harness.mjs';

const MSYS2 = 'C:\\msys64';
const HAVE =
  existsSync(join(MSYS2, 'ucrt64', 'bin', 'gcc.exe')) &&
  existsSync(join(MSYS2, 'ucrt64', 'bin', 'cmake.exe')) &&
  existsSync(join(MSYS2, 'ucrt64', 'bin', 'nasm.exe'));
const VCPKG = join(process.env.LOCALAPPDATA ?? '', 'Opcode', 'vcpkg');
const HAVE_VCPKG = existsSync(join(VCPKG, 'vcpkg.exe'));
const OFFLINE = !!process.env.OPCODE_E2E_OFFLINE;

const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);
const attr = (d, sel, name) => d.execute((s, n) => document.querySelector(s)?.getAttribute(n) ?? null, sel, name);
const text = (d, sel) => d.execute((s) => [...document.querySelectorAll(s)].map((e) => e.textContent).join('\n'), sel);
const exists = (d, sel) => d.execute((s) => !!document.querySelector(s), sel);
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
const setSetting = (d, key, value) => ipc(d, 'settings_set', { key, value });
/** Toasts with their details (errors carry the reason there). */
const toastTexts = (d) =>
  d.execute(() => [...document.querySelectorAll('.toast-body')].map((e) => e.textContent ?? ''));
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

async function validate(d) {
  const reports = await ipc(d, 'toolchains_detect', { hints: { includeX86: false, searchDefaults: true } });
  const env = reports.find(
    (r) => r.environment.root?.toLowerCase() === MSYS2.toLowerCase() && r.environment.subsystem === 'ucrt64',
  );
  assert.ok(env, 'no MSYS2 UCRT64 environment');
  const r = await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [] } });
  assert.equal(r.config.status, 'ready');
}

async function build(d, timeout = 180_000) {
  await d.execute(() => document.querySelector('[data-build-result]')?.removeAttribute('data-build-result'));
  await d.fire('build.build');
  await waitUntil(async () => (await attr(d, '[data-build-result]', 'data-build-result')) !== null, {
    timeout,
    interval: 500,
    message: 'build did not finish',
  });
  return attr(d, '[data-build-result]', 'data-build-result');
}

/** Run the built program in the terminal and wait for `expected`. */
async function runAndExpect(d, expected) {
  await d.fire('build.runWithoutBuilding');
  await waitUntil(async () => (await text(d, '.xterm-rows')).includes(expected), {
    timeout: 30000,
    message: `"${expected}" did not appear in the terminal`,
  });
}

/** Wait for the Review Changes panel, check it, apply. */
async function reviewAndApply(d, mustContain, timeout = 60000) {
  await waitUntil(() => exists(d, '[data-action="apply-plan"]'), {
    timeout,
    interval: 500,
    message: 'the diff review did not open',
  }).catch(async (e) => {
    throw new Error(`${e.message}; toasts: ${(await toastTexts(d)).join(' | ')}`);
  });
  const diff = await text(d, '.pkg-review');
  for (const m of mustContain) assert.ok(diff.includes(m), `the diff shows ${m}:\n${diff}`);
  await click(d, '[data-action="apply-plan"]');
  await waitUntil(async () => !(await exists(d, '[data-action="apply-plan"]')), { message: 'review did not close' });
}

async function newProject(d, templateId, name, projects, category) {
  await d.run('project.new');
  if (category === 'Assembly') {
    await waitUntil(() => exists(d, '.np-cats button'), { timeout: 15000 });
    await d.execute(() =>
      [...document.querySelectorAll('.np-cats button')].find((b) => b.textContent === 'Assembly')?.click(),
    );
  }
  await (await d.waitFor(`[data-template="${templateId}"]`, { timeout: 15000 })).click();
  await setInput(d, '[data-field="name"]', name);
  await setInput(d, '[data-field="location"]', projects);
}

async function waitProject(d, root) {
  await waitUntil(async () => (await ipc(d, 'build_info', {})).project?.root?.toLowerCase() === root.toLowerCase(), {
    timeout: 15000,
    message: `${root} not opened`,
  });
}

describe('M5 packages', { skip: !HAVE && 'no MSYS2 UCRT64 toolchain with CMake and NASM' }, () => {
  let app;
  let d;
  let projects;
  let cpp;

  before(async () => {
    app = await launch((home) => mkdirSync(join(home, 'projects')));
    d = app.driver;
    projects = join(app.home, 'projects');
    await validate(d);
    await setSetting(d, 'build.architecture', 'x64');
  });
  after(async () => {
    await app?.close();
  });

  it('one click: Boost + ASIO essentials in a new C++ project build and run', async () => {
    const name = 'net-m5';
    cpp = join(projects, name);
    await newProject(d, 'console-cpp', name, projects);
    await waitUntil(() => exists(d, '[data-essentials]'), { timeout: 15000, message: 'no essentials step' });
    // Suggestions depend on the template; "show all" lists every essential.
    await d.execute(() => document.querySelector('[data-essentials] .link-btn')?.click());
    await waitUntil(() => exists(d, '[data-essential="asio"] input'));
    await click(d, '[data-essential="boost"] input');
    await click(d, '[data-essential="asio"] input');
    await click(d, '[data-action="create"]');
    await reviewAndApply(d, ['find_package(Boost CONFIG REQUIRED)', 'Boost::headers', 'ASIO_STANDALONE', 'ws2_32']);
    const cml = readFileSync(join(cpp, 'CMakeLists.txt'), 'utf8');
    // One block per package, in the order they were picked.
    assert.ok(
      cml.includes(
        [
          '# Boost (added by Opcode)',
          'target_link_libraries(net-m5 PRIVATE Boost::headers)',
          '# ASIO (standalone) (added by Opcode)',
          'target_compile_definitions(net-m5 PRIVATE ASIO_STANDALONE _WIN32_WINNT=0x0A00)',
          'target_link_libraries(net-m5 PRIVATE ws2_32 mswsock)',
        ].join('\n'),
      ),
      cml,
    );
    const pf = JSON.parse(readFileSync(join(cpp, 'opcode.project.json'), 'utf8'));
    assert.deepEqual(
      pf.dependencies.map((x) => [x.name, x.source, x.package]),
      [
        ['boost', 'msys2', '{prefix}-boost'],
        ['asio', 'msys2', '{prefix}-asio'],
      ],
    );
    writeFileSync(
      join(cpp, 'src', 'main.cpp'),
      `#include <asio.hpp>
#include <boost/algorithm/string/case_conv.hpp>
#include <chrono>
#include <iostream>
#include <string>

int main() {
    asio::io_context io;
    asio::steady_timer timer(io, std::chrono::milliseconds(10));
    std::string word = "hello";
    timer.async_wait([&](const asio::error_code&) { word = boost::algorithm::to_upper_copy(word); });
    io.run();
    std::cout << "asio+boost " << word << std::endl;
}
`,
    );
    await settle();
    assert.equal(await build(d), 'ok');
    await runAndExpect(d, 'asio+boost HELLO');
  });

  it('searches MSYS2, installs nlohmann-json, reviews the CMake diff, builds and runs', async () => {
    await d.run('packages.show');
    await waitUntil(() => exists(d, '[data-field="pkg-query"]'), { timeout: 10000 });
    await setInput(d, '[data-field="pkg-query"]', 'nlohmann json');
    const row = '[data-package="mingw-w64-ucrt-x86_64-nlohmann-json"]';
    await waitUntil(() => exists(d, row), { timeout: 30000, message: 'nlohmann-json not found in MSYS2' });
    // Details: license, dependencies, size.
    await click(d, `${row} .link-btn`);
    await waitUntil(async () => (await text(d, `${row} .pkg-info`)).includes('MIT'), { timeout: 15000 });
    await click(d, `${row} [data-action="add"]`);
    // Installs through pacman first (Install-Toolchains.ps1), then plans with its CMake config.
    await reviewAndApply(d, ['find_package(nlohmann_json CONFIG REQUIRED)', 'nlohmann_json::nlohmann_json'], 600_000);
    writeFileSync(
      join(cpp, 'src', 'main.cpp'),
      `#include <iostream>
#include <nlohmann/json.hpp>

int main() {
    nlohmann::json j = {{"ide", "opcode"}, {"milestone", 5}};
    std::cout << "json " << j.dump() << std::endl;
}
`,
    );
    await settle();
    assert.equal(await build(d), 'ok');
    await runAndExpect(d, 'json {"ide":"opcode","milestone":5}');
  });

  it('vcpkg: magic_enum (not in MSYS2) goes into vcpkg.json and builds through manifest mode', {
    skip: !HAVE_VCPKG && 'vcpkg is not installed in %LOCALAPPDATA%\\Opcode\\vcpkg',
  }, async () => {
    await setInput(d, '[data-field="pkg-query"]', 'magic-enum');
    const row = '[data-package="magic-enum"][data-source="vcpkg"]';
    await waitUntil(() => exists(d, row), { timeout: 60000, message: 'magic-enum not found in vcpkg' });
    await click(d, `${row} [data-action="add"]`);
    await reviewAndApply(d, ['vcpkg.json', '"magic-enum"', 'find_package(magic_enum CONFIG REQUIRED)']);
    assert.ok(existsSync(join(cpp, 'vcpkg.json')));
    writeFileSync(
      join(cpp, 'src', 'main.cpp'),
      `#include <iostream>
#include <magic_enum/magic_enum.hpp>

enum class Color { Red, Green, Blue };

int main() { std::cout << "enum " << magic_enum::enum_name(Color::Green) << std::endl; }
`,
    );
    await settle();
    // The configure switches to vcpkg's toolchain (fresh) and builds the port.
    assert.equal(await build(d, 900_000), 'ok');
    assert.ok(existsSync(join(cpp, 'build', 'x64-debug', 'vcpkg_installed')), 'ports installed into the build folder');
    await runAndExpect(d, 'enum Green');
  });

  it('Include Paths & Libraries shows origins; a manual include writes CMake', async () => {
    await d.run('packages.showIncludePaths');
    await waitUntil(async () => (await text(d, '.include-paths')).includes('ws2_32'), {
      timeout: 15000,
      message: 'libraries not listed',
    });
    if (HAVE_VCPKG) assert.ok(await exists(d, '.include-paths [data-origin="vcpkg"]'), 'a vcpkg include folder');
    assert.ok(await exists(d, '.include-paths [data-origin="toolchain"]'), 'system libraries from the toolchain');
    mkdirSync(join(cpp, 'third_party', 'include'), { recursive: true });
    await click(d, '[data-action="add-include"]');
    const input = await d.waitFor('.palette-input');
    await input.type('third_party/include');
    await input.type(Keys.Enter);
    await reviewAndApply(d, ['target_include_directories(net-m5 PRIVATE "third_party/include")']);
    await settle();
    assert.equal(await build(d), 'ok');
    await d.run('packages.showIncludePaths');
    await waitUntil(async () => (await text(d, '.include-paths')).includes('third_party'), {
      timeout: 15000,
      message: 'the manual include is not listed after the build',
    });
  });

  it('failure path: a CMakeLists.txt edited after the preview is not overwritten', async () => {
    await d.run('packages.show');
    await setInput(d, '[data-field="pkg-query"]', '');
    await waitUntil(() => exists(d, '[data-catalog="fmt"] [data-action="add"]'), { timeout: 15000 });
    await click(d, '[data-catalog="fmt"] [data-action="add"]');
    await waitUntil(() => exists(d, '[data-action="apply-plan"]'), { timeout: 60000, message: 'no review' });
    const cmlPath = join(cpp, 'CMakeLists.txt');
    writeFileSync(cmlPath, `${readFileSync(cmlPath, 'utf8')}# edited meanwhile\n`);
    await click(d, '[data-action="apply-plan"]');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('changed since the preview')), {
      message: 'no stale-preview error',
    });
    const cml = readFileSync(cmlPath, 'utf8');
    assert.ok(!cml.includes('fmt::fmt'), 'nothing written');
    assert.ok(cml.includes('# edited meanwhile'), 'the user edit is kept');
  });

  it('asm registry: opcode-nasm-win64 into a NASM project wires includes automatically', async () => {
    const name = 'nasm-m5';
    const root = join(projects, name);
    await newProject(d, 'nasm-x64-console', name, projects, 'Assembly');
    await click(d, '[data-action="create"]');
    await waitProject(d, root);
    await d.run('packages.show');
    await click(d, '[data-tab="asm"]');
    await waitUntil(() => exists(d, '[data-asm="opcode-nasm-win64"] [data-action="add"]'), { timeout: 15000 });
    await click(d, '[data-asm="opcode-nasm-win64"] [data-action="add"]');
    await reviewAndApply(d, [
      'cmake/OpcodeAsmPackages.cmake',
      'include(cmake/OpcodeAsmPackages.cmake)',
      'opcode_asm_package(nasm-m5 opcode-nasm-win64 1.0.0 INCLUDE include)',
    ]);
    assert.ok(
      existsSync(join(app.home, 'asm-packages', 'opcode-nasm-win64', '1.0.0', 'include', 'opcode', 'win64.inc')),
    );
    const pf = JSON.parse(readFileSync(join(root, 'opcode.project.json'), 'utf8'));
    assert.deepEqual(pf.asmPackages, [{ name: 'opcode-nasm-win64', version: '1.0.0' }]);
    writeFileSync(
      join(root, 'src', 'main.asm'),
      `%include "opcode/win64.inc"
default rel
extern puts

FUNC main
    PUSH_NONVOL rbx
    ALLOC_STACK 32
    END_PROLOGUE
    lea rcx, [msg]
    call puts
    xor eax, eax
    EPILOGUE
ENDFUNC

section .rdata
msg: db "nasm package wired", 0
`,
    );
    await settle();
    assert.equal(await build(d), 'ok');
    await runAndExpect(d, 'nasm package wired');
  });

  it('asm registry: NASMX (pinned GitHub archive, SHA-256 checked) builds its sample', {
    skip: OFFLINE && 'offline',
  }, async () => {
    const root = join(projects, 'nasm-m5');
    await waitUntil(() => exists(d, '[data-asm="nasmx"] [data-action="add"]'), { timeout: 15000 });
    await click(d, '[data-asm="nasmx"] [data-action="add"]');
    await reviewAndApply(
      d,
      ['opcode_asm_package(nasm-m5 nasmx 1.4-35f709b INCLUDE inc)', '-w-pp-macro-def-case-single'],
      120_000,
    );
    writeFileSync(
      join(root, 'src', 'main.asm'),
      readFileSync(new URL('../../registry/tests/nasmx/main.asm', import.meta.url), 'utf8'),
    );
    await settle();
    assert.equal(await build(d), 'ok');
    await runAndExpect(d, 'Hello from NASMX');
  });

  it('restore: a fresh clone gets its assembly packages back', async () => {
    rmSync(join(app.home, 'asm-packages'), { recursive: true, force: true });
    await d.run('packages.restore');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('Packages restored')), {
      timeout: 120_000,
      message: `no restore result (${(await toastTexts(d)).join(' | ')})`,
    });
    assert.ok(existsSync(join(app.home, 'asm-packages', 'opcode-nasm-win64', '1.0.0', 'opcode-package.json')));
    assert.equal(await build(d), 'ok');
  });

  it('asm registry: opcode-gas-win64 in a GAS project (Intel syntax SEH macros)', async () => {
    const name = 'gas-m5';
    const root = join(projects, name);
    await newProject(d, 'gas-x64-console', name, projects, 'Assembly');
    await click(d, '[data-action="create"]');
    await waitProject(d, root);
    await d.run('packages.show');
    await click(d, '[data-tab="asm"]');
    await waitUntil(() => exists(d, '[data-asm="opcode-gas-win64"] [data-action="add"]'), { timeout: 15000 });
    await click(d, '[data-asm="opcode-gas-win64"] [data-action="add"]');
    await reviewAndApply(d, ['opcode_asm_package(gas-m5 opcode-gas-win64 1.0.0 INCLUDE include)']);
    writeFileSync(
      join(root, 'src', 'main.S'),
      `#include "opcode/win64-intel.inc"
    .intel_syntax noprefix
    .section .rdata,"dr"
msg: .asciz "gas package wired"
FUNC main
    PROLOGUE 32, rbx
    lea rcx, [rip + msg]
    call puts
    xor eax, eax
    EPILOGUE 32, rbx
ENDFUNC
`,
    );
    await settle();
    assert.equal(await build(d), 'ok');
    await runAndExpect(d, 'gas package wired');
  });

  it('failure path: a registry entry with a wrong SHA-256 is refused and nothing is installed', async () => {
    const reg = join(app.home, 'bad-registry');
    mkdirSync(join(reg, 'p'), { recursive: true });
    writeFileSync(join(reg, 'p', 'x.inc'), '%define X 1\n');
    writeFileSync(
      join(reg, 'index.json'),
      JSON.stringify({
        version: 1,
        packages: [
          {
            name: 'tampered-macros',
            version: '0.1.0',
            description: 'tampered download',
            assembler: 'nasm',
            arch: ['x64'],
            license: 'MIT',
            source: { files: [{ path: 'include/x.inc', url: 'p/x.inc', sha256: '0'.repeat(64) }] },
            include: ['include'],
          },
        ],
      }),
    );
    await setSetting(d, 'packages.asmRegistries', [join(reg, 'index.json')]);
    await setInput(d, '[data-field="asm-query"]', 'tampered');
    await waitUntil(() => exists(d, '[data-asm="tampered-macros"] [data-action="add"]'), { timeout: 15000 });
    await click(d, '[data-asm="tampered-macros"] [data-action="add"]');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('SHA-256 mismatch')), {
      timeout: 15000,
      message: 'no hash error',
    });
    assert.ok(!existsSync(join(app.home, 'asm-packages', 'tampered-macros', '0.1.0')), 'nothing installed');
  });

  it('Search GitHub lists unvetted repositories with license and stars', { skip: OFFLINE && 'offline' }, async () => {
    await setInput(d, '[data-field="asm-query"]', 'nasm macros');
    await click(d, '[data-action="github"]');
    await waitUntil(
      async () =>
        (await exists(d, '[data-github]')) || (await toastTexts(d)).some((t) => t.includes('GitHub search failed')),
      { timeout: 30000, message: 'GitHub search did not answer' },
    );
    const toasts = await toastTexts(d);
    if (toasts.some((t) => t.includes('rate limit'))) return; // GitHub's anonymous limit, not our failure
    const first = await text(d, '[data-github]');
    assert.match(first, /unvetted/);
    assert.match(first, /★ \d+/);
  });
});
