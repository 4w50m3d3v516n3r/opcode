// Refactoring R0 acceptance (docs/specs/REFACTORING_SPEC.md §10): clangd
// refactorings go through the Refactoring Preview and are one undo step across
// files; vendor files are blocked; the refactoring engine survives being
// killed while it checks a plan.
//
// The engine is OPCODE_REFACTORD, else the real opcode-refactord.exe when it
// is built (npm run build:refactord -- --testing), else the
// protocol-compatible stand-in (cargo build --release -p opcode-refactor
// --bin refactord-fake). Needs clangd and GCC in C:\msys64\ucrt64.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keys, launch, runFromMenu, waitUntil, writeSettings } from './harness.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BIN = 'C:/msys64/ucrt64/bin';
const CLANGD = existsSync(`${BIN}/clangd.exe`);
const FAKE = join(repo, 'target/release/refactord-fake.exe');
const REAL = join(repo, 'target/refactord-testing/opcode-refactord.exe');
const ENGINE = process.env.OPCODE_REFACTORD ?? (existsSync(REAL) ? REAL : FAKE);
const REAL_ENGINE = !/refactord-fake/.test(ENGINE);

const FILES = {
  'src/main.cpp': `#include <cstdio>

#include "../third_party/vendor.h"
#include "counter.h"
#include "shape.h"

int main() {
  const char *quote = "She said \\"hi\\"\\n";
  Counter c;
  std::printf("%s%d %d %d\\n", quote, c.next(), area(Rect{3, 4}), vendor_value());
  return 0;
}
`,
  'src/counter.h': `#pragma once

class Counter {
public:
  int next() {
    return ++value_;
  }

private:
  int value_ = 0;
};
`,
  'src/counter.cpp': '#include "counter.h"\n',
  'src/shape.h': `#pragma once

struct Rect {
  int w, h;
};

int area(const Rect &r);
`,
  'src/shape.cpp': `#include "shape.h"

int area(const Rect &r) { return r.w * r.h; }
`,
  'src/geo.cpp': `namespace geo {
struct Point {
  int x, y;
};
Point origin() { return {1, 2}; }
} // namespace geo

int sum() {
  auto p = geo::origin();
  return p.x + p.y;
}
`,
  'third_party/vendor.h': `#pragma once

inline int vendor_value() { return 1; }
`,
};

/** 1-based line and column of `needle` (plus `offset`) in a fixture file. */
function at(rel, needle, offset = 1) {
  const text = FILES[rel];
  const i = text.indexOf(needle);
  assert.ok(i >= 0, `${needle} not in ${rel}`);
  const before = text.slice(0, i + offset);
  return [before.split('\n').length, i + offset - before.lastIndexOf('\n')];
}

const editorText = (d) =>
  d.execute(() => (document.querySelector('.editor-view .view-lines')?.textContent ?? '').replace(/\u00a0/g, ' '));

async function keys(d, ...seq) {
  const actions = [];
  for (const k of seq) {
    const parts = k.split('+');
    for (const p of parts) actions.push({ type: 'keyDown', value: p });
    for (const p of parts.reverse()) actions.push({ type: 'keyUp', value: p });
  }
  await d.cmd('POST', '/actions', { actions: [{ type: 'key', id: 'kbd', actions }] });
  await d.cmd('DELETE', '/actions');
}
const CTRL = '\uE009';

describe('R0 refactoring foundation', {
  skip: (!CLANGD || !existsSync(ENGINE)) && 'clangd or the engine missing',
}, () => {
  let app;
  let d;
  let ws;

  before(async () => {
    process.env.OPCODE_REFACTORD = ENGINE;
    process.env.OPCODE_REFACTORD_CHECK_DELAY_MS = '1500';
    app = await launch((home) => {
      ws = join(home, 'ws');
      for (const [rel, text] of Object.entries(FILES)) {
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        writeFileSync(join(ws, rel), text);
      }
      const db = ['main.cpp', 'counter.cpp', 'shape.cpp', 'geo.cpp'].map((f) => ({
        directory: join(ws, 'src'),
        file: join(ws, 'src', f),
        arguments: [`${BIN}/g++.exe`, '-std=c++17', '-c', f],
      }));
      writeFileSync(join(ws, 'compile_commands.json'), JSON.stringify(db, null, 2));
      writeSettings(home, { 'workspace.lastFolder': ws });
    });
    d = app.driver;
  });

  after(async () => {
    await app?.close();
  });

  const open = async (rel, needle, offset) => {
    const [line, column] = at(rel, needle, offset);
    await d.run('file.open', { path: join(ws, rel), line, column });
    await waitUntil(async () => (await editorText(d)).length > 0, { message: `editor for ${rel} did not render` });
  };

  /** Open the Refactor menu at the cursor until clangd offers `title`, and choose it. */
  async function choose(title) {
    await waitUntil(
      async () => {
        await d.fire('refactor.quickActions');
        const found = await waitUntil(
          () =>
            d.execute(
              (t) => [...document.querySelectorAll('.palette-item')].some((e) => e.textContent.includes(t)),
              title,
            ),
          { timeout: 3000 },
        ).then(
          () => true,
          () => false,
        );
        if (!found) await keys(d, Keys.Escape);
        return found;
      },
      { timeout: 60000, interval: 1000, message: `clangd did not offer '${title}'` },
    );
    await d.execute((t) => {
      const item = [...document.querySelectorAll('.palette-item')].find((e) => e.textContent.includes(t));
      item.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      item.click();
    }, title);
    await d.waitFor('.rf-preview .rf-name', { timeout: 15000 });
  }

  const previewState = () =>
    d.execute(() => ({
      title: document.querySelector('.rf-name')?.textContent,
      confidence: document.querySelector('.rf-badge')?.dataset.confidence,
      meta: [...document.querySelectorAll('.rf-meta')].map((e) => e.textContent).join(' | '),
      files: [...document.querySelectorAll('.rf-file')].map((e) => e.dataset.path),
      notes: [...document.querySelectorAll('.rf-note')].map((e) => `${e.dataset.code}: ${e.textContent}`),
      applyDisabled: document.querySelector('[data-action="apply"]')?.disabled,
    }));

  const waitChecked = (re) =>
    waitUntil(async () => re.test((await previewState()).meta + (await previewState()).notes.join('\n')), {
      timeout: 20000,
      message: `the parse check did not finish (${re})`,
    });

  async function apply() {
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 10000 })).click();
    await waitUntil(async () => !(await d.execute(() => !!document.querySelector('.rf-name'))), {
      timeout: 10000,
      message: 'the preview did not close after applying',
    });
  }

  it('converts a string literal through the preview; Ctrl+Z undoes it, redo and menu undo work', async () => {
    await open('src/main.cpp', 'She said', 2);
    await choose('Convert to raw string');
    await waitChecked(/Parses without new errors/);
    const s = await previewState();
    assert.equal(s.confidence, 'safe', JSON.stringify(s));
    assert.deepEqual(s.files.length, 1);
    await apply();
    await waitUntil(async () => (await editorText(d)).includes('R"(She said "hi"'), {
      message: 'the raw string did not appear',
    });
    assert.equal(readFileSync(join(ws, 'src/main.cpp'), 'utf8'), FILES['src/main.cpp'], 'open files stay unsaved');

    // Ctrl+Z right after the refactoring undoes the refactoring.
    await (await d.$('.editor-view .view-lines')).click();
    await keys(d, `${CTRL}+z`);
    await waitUntil(async () => (await editorText(d)).includes('"She said \\"hi\\"'), {
      message: 'Ctrl+Z did not undo the refactoring',
    });
    await d.run('refactor.redo');
    await waitUntil(async () => (await editorText(d)).includes('R"(She said'), { message: 'redo failed' });
    await runFromMenu(d, 'Edit', 'Refactor', 'Undo Refactoring');
    await waitUntil(async () => (await editorText(d)).includes('"She said \\"hi\\"'), {
      message: 'Edit > Refactor > Undo Refactoring did not undo',
    });
  });

  it('moves a method body to the closed source file as one undoable step, with per-change checkboxes', async () => {
    await open('src/counter.h', 'next()');
    await choose('Move function body to out-of-line');
    let s = await previewState();
    assert.equal(s.files.length, 2, JSON.stringify(s));
    // Uncheck the change in counter.cpp: only part of an atomic refactoring.
    await d.execute(() => {
      const row = [...document.querySelectorAll('.rf-file')].find((e) => e.dataset.path.endsWith('counter.cpp'));
      row.querySelector('input[type=checkbox]').click();
    });
    await waitUntil(async () => (await previewState()).confidence === 'unsafe', {
      message: 'unchecking a change did not mark the plan unsafe',
    });
    s = await previewState();
    assert.ok(
      s.notes.some((n) => n.startsWith('partial:')),
      JSON.stringify(s.notes),
    );
    await d.execute(() => {
      const row = [...document.querySelectorAll('.rf-file')].find((e) => e.dataset.path.endsWith('counter.cpp'));
      row.querySelector('input[type=checkbox]').click();
    });
    await waitUntil(async () => (await previewState()).confidence !== 'unsafe', { message: 'recheck failed' });
    await waitChecked(/Parses without new errors/);
    await apply();
    await waitUntil(() => readFileSync(join(ws, 'src/counter.cpp'), 'utf8').includes('Counter::next()'), {
      message: 'counter.cpp (closed) was not written',
    });
    assert.match(await editorText(d), /int next\(\);/);

    await d.run('refactor.undo');
    await waitUntil(() => readFileSync(join(ws, 'src/counter.cpp'), 'utf8') === FILES['src/counter.cpp'], {
      message: 'undo did not restore counter.cpp',
    });
    await waitUntil(async () => (await editorText(d)).includes('return ++value_;'), {
      message: 'undo did not restore counter.h',
    });
  });

  it('renames across files through the preview (F2 input)', async () => {
    await open('src/shape.cpp', 'area(');
    await open('src/shape.h', 'area(');
    await open('src/main.cpp', 'area(Rect');
    await d.fire('refactor.rename');
    const input = await d.waitFor('.palette-input');
    await input.click();
    await keys(d, `${CTRL}+a`);
    await d.typeKeys(`surface${Keys.Enter}`);
    await d.waitFor('.rf-preview .rf-name', { timeout: 30000 });
    const s = await previewState();
    assert.match(s.title, /Rename 'area' to 'surface'/);
    assert.equal(s.files.length, 3, JSON.stringify(s.files));
    await waitChecked(/Parses without new errors|notChecked/);
    await apply();
    await waitUntil(async () => (await editorText(d)).includes('surface(Rect{3, 4})'), {
      message: 'main.cpp was not renamed',
    });
    await d.run('refactor.undo');
    await waitUntil(async () => (await editorText(d)).includes('area(Rect{3, 4})'), { message: 'undo failed' });
  });

  it('blocks a refactoring that would change a vendor file', async () => {
    await open('src/main.cpp', 'vendor_value()');
    await d.fire('refactor.rename');
    const input = await d.waitFor('.palette-input');
    await input.click();
    await keys(d, `${CTRL}+a`);
    await d.typeKeys(`vendor_answer${Keys.Enter}`);
    await d.waitFor('.rf-preview .rf-name', { timeout: 30000 });
    const s = await previewState();
    assert.ok(
      s.notes.some((n) => n.startsWith('vendor:')),
      JSON.stringify(s.notes),
    );
    assert.equal(s.confidence, 'unsafe');
    assert.equal(s.applyDisabled, true);
    await d.run('refactor.cancelPreview');
    assert.equal(readFileSync(join(ws, 'third_party/vendor.h'), 'utf8'), FILES['third_party/vendor.h']);
  });

  it('reports the error a refactoring would add before it is applied (real engine)', {
    skip: !REAL_ENGINE && 'needs opcode-refactord',
  }, async () => {
    // clangd 22 writes `Point` for `geo::Point` (golden case expand-auto-namespaced).
    await open('src/geo.cpp', 'auto p', 1);
    await choose('Replace with deduced type');
    await waitChecked(/newError: .*Point/);
    const s = await previewState();
    assert.equal(s.confidence, 'needsReview', JSON.stringify(s));
    await d.run('refactor.cancelPreview');
    assert.equal(readFileSync(join(ws, 'src/geo.cpp'), 'utf8'), FILES['src/geo.cpp']);
  });

  it('survives the refactoring engine being killed while it checks a plan', async () => {
    await open('src/main.cpp', 'She said', 2);
    await choose('Convert to raw string');
    await waitUntil(async () => (await previewState()).meta.includes('Checking'), { message: 'no check running' });
    const exe = ENGINE.split(/[\\/]/).pop();
    execFileSync('taskkill', ['/F', '/IM', exe], { stdio: 'ignore' });
    await waitChecked(/notChecked: .*stopped/);
    let s = await previewState();
    assert.equal(s.confidence, 'needsReview', 'unchecked plans need review');
    assert.equal(s.applyDisabled, false, 'an unchecked plan can still be applied');
    await d.run('refactor.cancelPreview');

    // The next refactoring restarts the engine and is checked again.
    await choose('Convert to raw string');
    await waitChecked(/Parses without new errors/);
    s = await previewState();
    assert.equal(s.confidence, 'safe', JSON.stringify(s));
    await d.run('refactor.cancelPreview');
  });
});
