// M1 acceptance: editor + languages, clangd, NASM/GAS + asm-docs, Explorer,
// search, terminal; failure paths; latency and large-file budgets.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  chooseMenuItem,
  Keys,
  launch,
  menuLabels,
  PERF_SKIP,
  pointer,
  toastTexts,
  waitUntil,
  writeSettings,
} from './harness.mjs';

const CLANGD = existsSync('C:/msys64/ucrt64/bin/clangd.exe');
const CLANG_FORMAT = existsSync('C:/msys64/ucrt64/bin/clang-format.exe');

const MATH_ASM = `; Win64 leaf function: rcx + rdx
default rel
section .text
global add_nasm

add_nasm:
    lea     rax, [rcx + rdx]
    ret

loop_demo:
    xor     eax, eax
.next:
    add     eax, 1
    cmp     eax, 10
    jne     .next
    ret
`;

const ATT_S = `    .text
    .globl  add_att
add_att:
    pushq   %rbp
    movq    %rsp, %rbp
    leaq    (%rcx,%rdx), %rax
    popq    %rbp
    ret
`;

const MAIN_C = `#include <stdio.h>
#include <windows.h>

int main(void) {
    MessageBoxA(NULL, "hi", "Opcode", MB_OK);
    return undefined_symbol;
}
`;

const text = (d) =>
  d.execute(() => (document.querySelector('.editor-view .view-lines')?.textContent ?? '').replace(/\u00a0/g, ' '));

describe('M1 editor & languages', () => {
  let app;
  let d;
  let ws;

  before(async () => {
    app = await launch((home) => {
      ws = join(home, 'ws');
      mkdirSync(join(ws, 'src'), { recursive: true });
      writeFileSync(join(ws, 'src', 'math.asm'), MATH_ASM);
      writeFileSync(join(ws, 'src', 'att.S'), ATT_S);
      writeFileSync(join(ws, 'src', 'main.c'), MAIN_C);
      writeFileSync(join(ws, '.gitignore'), 'build/\n');
      mkdirSync(join(ws, 'build'));
      writeFileSync(join(ws, 'build', 'ignored.asm'), 'mov rax, 1\n');
      // 100k-line file for the open-time budget.
      const big = Array.from({ length: 100_000 }, (_, i) => `int v${i} = ${i}; /* line ${i + 1} */`).join('\n');
      writeFileSync(join(ws, 'big.c'), `// BIG FILE START\n${big}\n`);
      writeSettings(home, {
        // Startup reopens the last folder (the command-line path is unit-tested in Rust;
        // tauri-driver passes its args to WebView2, not to the program).
        'workspace.lastFolder': ws,
        // Failure path: asm-lsp configured to a path that does not exist.
        'asmLsp.path': 'C:\\definitely\\missing\\asm-lsp.exe',
      });
    });
    d = app.driver;
  });

  after(async () => {
    await app?.close();
  });

  const open = async (rel, line, column) => {
    await d.run('file.open', { path: join(ws, rel), ...(line ? { line, column } : {}) });
    await waitUntil(async () => (await text(d)).length > 0, { message: `editor for ${rel} did not render` });
  };

  it('reopens the last folder at startup and lists it in the Explorer', async () => {
    await d.run('workbench.showExplorer');
    await waitUntil(
      async () =>
        (
          await d.execute(() => [...document.querySelectorAll('.tree-row')].map((r) => r.textContent).join('|'))
        ).includes('src'),
      {
        message: 'Explorer did not list src',
      },
    );
  });

  it('opens a file via Go to File and highlights NASM mnemonic families', async () => {
    // Quick open through the real palette (the command resolves when the pick completes).
    await d.fire('workbench.quickOpen');
    const input = await d.waitFor('.palette-input');
    await input.type('mathasm');
    await waitUntil(async () => (await d.execute(() => document.querySelectorAll('.palette-item').length)) > 0);
    await input.type(Keys.Enter);
    await waitUntil(async () => (await text(d)).includes('add_nasm'), { message: 'math.asm did not open' });
    // `ret` is a control-flow mnemonic: it must get the asm.mnemonic.control colour.
    await waitUntil(
      async () =>
        (await d.execute(() => {
          const span = [...document.querySelectorAll('.editor-view .view-line span span')].find(
            (s) => s.textContent === 'ret',
          );
          return span ? getComputedStyle(span).color : '';
        })) === 'rgb(255, 143, 143)',
      { message: 'ret is not coloured as a control-flow mnemonic' },
    );
  });

  it('the editor context menu is the app menu: opaque, with shortcuts; no refactorings in assembly', async () => {
    const pt = await d.execute(() => {
      const r = document.querySelector('.editor-view .view-lines').getBoundingClientRect();
      return { x: Math.round(r.left + 60), y: Math.round(r.top + 10) };
    });
    await d.cmd('POST', '/actions', {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [
            { type: 'pointerMove', origin: 'viewport', x: pt.x, y: pt.y },
            { type: 'pointerDown', button: 2 },
            { type: 'pointerUp', button: 2 },
          ],
        },
      ],
    });
    await d.cmd('DELETE', '/actions');
    await d.waitFor('.menu-popup');
    const menu = await d.execute(() => ({
      background: getComputedStyle(document.querySelector('.menu-popup')).backgroundColor,
      items: [...document.querySelectorAll('.menu-popup .menu-item')].map((e) => e.textContent),
      monaco: !!document.querySelector('.monaco-menu'),
    }));
    assert.match(menu.background, /^rgb\(/);
    assert.ok(menu.items.includes('CopyCtrl+C'), menu.items.join(', '));
    assert.ok(!menu.items.some((t) => t.startsWith('Refactor')), menu.items.join(', '));
    assert.ok(menu.items.includes('Toggle BreakpointF9'), menu.items.join(', '));
    assert.ok(!menu.items.some((t) => /Run to Cursor|Assembly Output/.test(t)), menu.items.join(', '));
    assert.equal(menu.monaco, false);
    await d.typeKeys(Keys.Escape);
    await waitUntil(() => d.execute(() => !document.querySelector('.menu-popup')), {
      message: 'Escape did not close the context menu',
    });
  });

  it('shows instruction docs, flags and the AT&T translation for the current line', async () => {
    await open('src\\math.asm', 13); // add eax, 1
    await d.run('asmDocs.showDocs');
    const body = await d.waitFor('.markdown-body', { timeout: 8000 });
    await waitUntil(async () => (await body.text()).includes('ADD'), { message: 'docs pane did not show ADD' });
    const md = await body.text();
    assert.match(md, /Writes:\s*OF\s+SF\s+ZF/);
    assert.match(md, /addl \$1, %eax/);
  });

  it('answers hovers through the plugin worker (alias jne → jnz)', async () => {
    await open('src\\math.asm', 15, 6); // cursor on `jne`
    await d.run('editor.action', { id: 'editor.action.showHover' });
    await waitUntil(
      async () =>
        (await d.execute(() => document.querySelector('.monaco-hover')?.textContent ?? '')).includes(
          'Jumps if not zero',
        ),
      {
        message: 'hover did not appear',
      },
    );
  });

  it('converts a GAS file to Intel syntax, and closing asks before discarding', async () => {
    await open('src\\att.S');
    await d.run('asmDocs.convertFile');
    await waitUntil(async () => (await text(d)).includes('.intel_syntax noprefix'), {
      message: 'file was not converted',
    });
    assert.match(await text(d), /push rbp/);
    assert.match(await text(d), /lea rax, \[rcx \+ rdx\]/);
    // Failure path: closing a dirty editor prompts; choose "Don't Save".
    await d.fire('workbench.closeActiveEditor');
    const input = await d.waitFor('.palette-input');
    await input.type("Don't");
    await input.type(Keys.Enter);
    await waitUntil(
      async () => !(await d.execute(() => document.querySelector('.dock-tab.active')?.textContent?.includes('att.S'))),
    );
    assert.equal(readFileSync(join(ws, 'src', 'att.S'), 'utf8'), ATT_S, 'file on disk must be unchanged');
  });

  it('reports a missing language server without breaking the editor', async () => {
    await waitUntil(async () => (await toastTexts(d)).some((t) => /asm-lsp is not available/.test(t)), {
      timeout: 8000,
      message: 'no notification for the missing asm-lsp',
    });
    assert.ok(await d.execute(() => !!document.querySelector('.lsp-error')));
  });

  it('runs clangd and shows its diagnostics in the Problems panel', {
    skip: !CLANGD && 'clangd not installed',
  }, async () => {
    await open('src\\main.c');
    await d.run('workbench.showProblems');
    await waitUntil(
      async () =>
        (await d.execute(() => document.querySelector('.problems-panel')?.textContent ?? '')).includes(
          'undefined_symbol',
        ),
      {
        timeout: 30000,
        message: 'clangd diagnostic did not arrive',
      },
    );
    // <windows.h> must resolve: no diagnostic about missing headers.
    assert.doesNotMatch(
      await d.execute(() => document.querySelector('.problems-panel')?.textContent ?? ''),
      /file not found/,
    );
  });

  it('Format Document puts braces where format.braceStyle says; a project .clang-format wins', {
    skip: !CLANG_FORMAT && 'clang-format not installed',
  }, async () => {
    const file = join(ws, 'src', 'fmt.c');
    const setStyle = (value) =>
      d.executeAsync(
        (v) => window.__TAURI_INTERNALS__.invoke('settings_set', { key: 'format.braceStyle', value: v }),
        value,
      );
    const formatted = async (want, message) => {
      await d.run('editor.action', { id: 'editor.action.formatDocument' });
      await d.run('file.save');
      try {
        await waitUntil(async () => readFileSync(file, 'utf8') === want, { timeout: 15000, message });
      } catch (e) {
        throw new Error(`${e.message}; the file is:\n${readFileSync(file, 'utf8')}`);
      }
    };
    writeFileSync(file, 'int twice(int x) {\n    if (x > 0) { return 2 * x; }\n    return 0;\n}\n');
    try {
      await setStyle('allman');
      await open('src\\fmt.c');
      await formatted(
        'int twice(int x)\n{\n    if (x > 0)\n    {\n        return 2 * x;\n    }\n    return 0;\n}\n',
        "allman: every brace on its own line, the file's 4 spaces kept",
      );
      await setStyle('linux');
      await formatted(
        'int twice(int x)\n{\n    if (x > 0) {\n        return 2 * x;\n    }\n    return 0;\n}\n',
        "linux: the function's brace on its own line, the if's attached",
      );
      // The project's own style wins over the setting.
      writeFileSync(join(ws, '.clang-format'), 'BasedOnStyle: LLVM\n');
      await formatted(
        'int twice(int x) {\n  if (x > 0) {\n    return 2 * x;\n  }\n  return 0;\n}\n',
        'the project .clang-format (LLVM) was not used',
      );
    } finally {
      rmSync(join(ws, '.clang-format'), { force: true });
      await setStyle(null);
      await d.run('workbench.closeAllEditors').catch(() => {});
    }
  });

  it('searches the workspace, honouring .gitignore', async () => {
    await d.run('workbench.showSearch');
    const input = await d.waitFor('.search-panel input');
    await input.type('rax');
    await waitUntil(
      async () =>
        (await d.execute(() => document.querySelector('.search-status')?.textContent ?? '')).includes('results'),
      {
        message: 'search did not finish',
      },
    );
    const files = await d.execute(() =>
      [...document.querySelectorAll('.search-file-head')].map((e) => e.getAttribute('title')).join('|'),
    );
    assert.match(files, /math\.asm/);
    assert.doesNotMatch(files, /ignored\.asm/);
  });

  it('the Explorer has a context menu: new items in that folder, rename, delete, copy the path', async () => {
    // Not the user's clipboard.
    await d.execute(() => {
      navigator.clipboard.writeText = async (t) => {
        window.__copied = t;
      };
    });
    await d.run('workbench.showExplorer');
    const rows = () => d.execute(() => [...document.querySelectorAll('.tree-row')].map((e) => e.title));
    const selected = () => d.execute(() => document.querySelector('.tree-row.selected')?.title);
    const rightClick = async (path) => {
      const p = await d.execute((t) => {
        const e = [...document.querySelectorAll('.tree-row')].find((r) => r.title === t);
        const r = e?.getBoundingClientRect();
        return r && { x: Math.round(r.left + 40), y: Math.round(r.top + r.height / 2) };
      }, path);
      assert.ok(p, `${path} is not in ${(await rows()).join(', ')}`);
      await pointer(d, p.x, p.y, 2);
      await d.waitFor('.menu-popup');
    };
    const answer = async (value) => {
      await d.waitFor('.palette-input');
      await d.typeKeys(value + Keys.Enter);
    };
    const gone = () =>
      waitUntil(() => d.execute(() => !document.querySelector('.menu-popup')), { message: 'the menu stays open' });

    // A folder that is closed: the new item opens it and is selected.
    mkdirSync(join(ws, 'lib'));
    await waitUntil(async () => (await rows()).includes(join(ws, 'lib')), { message: 'lib is not listed' });
    await rightClick(join(ws, 'lib'));
    assert.deepEqual(await menuLabels(d), [
      'New File…',
      'New Folder…',
      'Rename…',
      'Delete',
      'Copy Full Path',
      'Copy Relative Path',
      'Open in File Explorer',
      'Open in Terminal',
    ]);
    await chooseMenuItem(d, 'New Folder…');
    await answer('deep');
    await waitUntil(async () => (await selected()) === join(ws, 'lib', 'deep'), { message: 'deep is not selected' });
    assert.ok(existsSync(join(ws, 'lib', 'deep')));

    await rightClick(join(ws, 'lib', 'deep'));
    await chooseMenuItem(d, 'New File…');
    await answer('util.inc');
    const file = join(ws, 'lib', 'deep', 'util.inc');
    await waitUntil(async () => (await selected()) === file, { message: 'util.inc is not selected' });
    assert.ok(existsSync(file));

    await rightClick(file);
    assert.equal((await menuLabels(d))[0], 'Open');
    await chooseMenuItem(d, 'Copy Relative Path');
    await waitUntil(() => d.execute(() => window.__copied === 'lib\\deep\\util.inc'), { message: 'nothing copied' });
    await rightClick(file);
    await chooseMenuItem(d, 'Copy Full Path');
    await waitUntil(async () => (await d.execute(() => window.__copied)) === file, { message: 'full path not copied' });

    await rightClick(file);
    await chooseMenuItem(d, 'Rename…');
    await waitUntil(() => d.execute(() => document.querySelector('.palette-input')?.value === 'util.inc'));
    await d.execute(() => document.querySelector('.palette-input').select());
    await d.typeKeys(`tools.inc${Keys.Enter}`);
    const renamed = join(ws, 'lib', 'deep', 'tools.inc');
    await waitUntil(() => existsSync(renamed) && !existsSync(file), { message: 'the file was not renamed' });

    // Shift+F10 on the selected row, and Escape.
    await waitUntil(async () => (await rows()).includes(renamed), { message: 'tools.inc is not listed' });
    await d.execute(
      (t) => {
        document.querySelector('.tree').focus();
        [...document.querySelectorAll('.tree-row')].find((r) => r.title === t).click();
      },
      join(ws, 'lib', 'deep'),
    );
    await d.execute(() =>
      document
        .querySelector('.tree')
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })),
    );
    await d.waitFor('.menu-popup');
    assert.equal((await menuLabels(d))[0], 'New File…');
    await d.typeKeys(Keys.Escape);
    await gone();

    // Below the files: the folder itself, which cannot be renamed or deleted here.
    const below = await d.execute(() => {
      const r = document.querySelector('.tree').getBoundingClientRect();
      return { x: Math.round(r.left + 40), y: Math.round(r.bottom - 6) };
    });
    await pointer(d, below.x, below.y, 2);
    await d.waitFor('.menu-popup');
    assert.deepEqual(await menuLabels(d), [
      'New File…',
      'New Folder…',
      'Copy Full Path',
      'Open in File Explorer',
      'Open in Terminal',
    ]);
    await d.typeKeys(Keys.Escape);
    await gone();
  });

  it('runs a command in the integrated terminal', async () => {
    await d.run('terminal.new');
    await d.waitFor('.xterm-rows', { timeout: 10000 });
    await waitUntil(
      async () => (await d.execute(() => document.querySelector('.xterm-rows')?.textContent ?? '')).includes('>'),
      {
        timeout: 15000,
        message: 'shell prompt did not appear',
      },
    );
    await d.typeKeys(`echo opcode-e2e-ok${Keys.Enter}`);
    await waitUntil(
      async () =>
        (
          (await d.execute(() => document.querySelector('.xterm-rows')?.textContent ?? '')).match(/opcode-e2e-ok/g) ??
          []
        ).length >= 2,
      {
        timeout: 10000,
        message: 'echo output did not appear',
      },
    );
  });

  it('PERF: opens a 100k-line file in under 300 ms and scrolls at 60 fps', { skip: PERF_SKIP }, async () => {
    const r = await d.executeAsync(
      async (path) => {
        const t0 = performance.now();
        await window.__TAURI_INTERNALS__.invoke('commands_execute', { id: 'file.open', args: { path } });
        // Monaco renders spaces as U+00A0.
        while (
          !document
            .querySelector('.editor-view .view-lines')
            ?.textContent?.replace(/ /g, ' ')
            .includes('BIG FILE START')
        ) {
          await new Promise((res) => requestAnimationFrame(res));
        }
        const openMs = performance.now() - t0;
        // Scroll for ~1 s with wheel events, one per frame; record frame times.
        const target = document.querySelector('.editor-view .monaco-scrollable-element');
        const frames = [];
        let last = performance.now();
        for (let i = 0; i < 60; i++) {
          target.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, bubbles: true, cancelable: true }));
          await new Promise((res) => requestAnimationFrame(res));
          const now = performance.now();
          frames.push(now - last);
          last = now;
        }
        frames.sort((a, b) => a - b);
        return { openMs, medianFrame: frames[30], p95Frame: frames[57], long: frames.filter((f) => f > 25).length };
      },
      join(ws, 'big.c'),
    );
    console.log(
      `[perf] 100k-line open: ${r.openMs.toFixed(0)} ms; scroll frame median ${r.medianFrame.toFixed(1)} ms, p95 ${r.p95Frame.toFixed(1)} ms, frames >25 ms: ${r.long}/60`,
    );
    assert.ok(r.openMs < 300, `open took ${r.openMs.toFixed(0)} ms (budget 300)`);
    assert.ok(r.medianFrame < 18, `scroll median frame ${r.medianFrame.toFixed(1)} ms`);
  });

  it('PERF: every keystroke is visible in the next frame (ADR-008)', { skip: PERF_SKIP }, async () => {
    // Platform baseline in this same session: presentation latency of a plain <input>.
    const presented = () =>
      d.execute(() => {
        window.__pres = [];
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) if (e.name === 'keydown') window.__pres.push(e.duration);
        }).observe({ type: 'event', durationThreshold: 16 });
      });
    // (The Go to File box: a plain text input in the app's own chrome.)
    await d.fire('workbench.quickOpen');
    const pi = await d.waitFor('.palette-input');
    await pi.click();
    await presented();
    await d.typeKeys('q'.repeat(60), 40);
    await new Promise((r) => setTimeout(r, 300));
    const base = (await d.execute(() => window.__pres)).sort((a, b) => a - b);
    await pi.type(Keys.Escape);
    const baseMedian = base.length >= 30 ? base[Math.floor(base.length / 2)] : 16;

    await open('src\\main.c', 7);
    await d.execute(() => {
      // During a frame, document.timeline.currentTime is that frame's start time
      // (the same for every rAF callback), so we can tell which frame rendered the
      // keystroke and how long the editor worked in it.
      const s = { pending: null, sinceKey: [], work: [], presented: [] };
      window.__lat = s;
      document.addEventListener('keydown', (e) => (s.pending = e.timeStamp), true);
      new MutationObserver(() => {
        if (s.pending === null) return;
        const frameStart = document.timeline.currentTime;
        s.sinceKey.push(frameStart - s.pending); // keydown → start of the frame that shows it
        s.work.push(performance.now() - frameStart); // editor work inside that frame
        s.pending = null;
      }).observe(document.querySelector('.editor-view .view-lines'), {
        childList: true,
        subtree: true,
        characterData: true,
      });
      new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (e.name === 'keydown') s.presented.push(e.duration);
      }).observe({ type: 'event', durationThreshold: 16 });
    });
    const N = 300;
    // 40 ms between keys (a fast typist); back-to-back events would measure queueing, not latency.
    await d.typeKeys('x'.repeat(N), 40);
    await new Promise((r) => setTimeout(r, 500));
    const s = await d.execute(() => window.__lat);
    const sorted = (a) => [...a].sort((x, y) => x - y);
    const p = (a, q) => sorted(a)[Math.min(a.length - 1, Math.floor(q * a.length))] ?? 0;
    // The next frame starts at most one vsync interval (16.7 ms at 60 Hz) after the keydown.
    const nextFrame = s.sinceKey.filter((t) => t <= 17.5).length;
    console.log(
      `[perf] keystrokes visible in the next frame: ${nextFrame}/${s.sinceKey.length}; editor work p50 ${p(s.work, 0.5).toFixed(1)} ms, p99 ${p(s.work, 0.99).toFixed(1)} ms; presentation median ${p(s.presented, 0.5)} ms (plain-input baseline ${baseMedian} ms)`,
    );
    // Presentation: no worse than the platform baseline plus one 8 ms bucket (ADR-008).
    const editorMedian = s.presented.length >= N / 2 ? p(s.presented, 0.5) : 16;
    assert.ok(editorMedian <= baseMedian + 8, `presentation median ${editorMedian} ms vs baseline ${baseMedian} ms`);
    assert.ok(s.sinceKey.length >= N * 0.95, `only ${s.sinceKey.length}/${N} keystrokes rendered`);
    assert.ok(
      nextFrame / s.sinceKey.length >= 0.99,
      `${s.sinceKey.length - nextFrame} keystrokes needed more than one frame`,
    );
    assert.ok(p(s.work, 0.99) < 8, `editor work p99 ${p(s.work, 0.99).toFixed(1)} ms (budget 8 ms)`);
  });
});
