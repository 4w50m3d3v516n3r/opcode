// Refactoring R1 (docs/specs/REFACTORING_SPEC.md §5, ADR-019): rename through
// the engine. F2 renames in place: the occurrences light up, a counter shows
// the other files, Enter applies a Safe plan, Shift+Enter or a plan that needs
// review opens the preview, Escape cancels. Needs the real opcode-refactord
// (npm run build:refactord -- --testing), clangd and GCC in C:\msys64\ucrt64.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keys, launch, waitUntil, writeSettings } from './harness.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BIN = 'C:/msys64/ucrt64/bin';
const CLANGD = existsSync(`${BIN}/clangd.exe`);
const ENGINE = process.env.OPCODE_REFACTORD ?? join(repo, 'target/refactord-testing/opcode-refactord.exe');

const FILES = {
  'src/main.cpp': `#include <cstdio>

#include "shape.h"

#define TWICE(v) (scale(v) * 2)

int doubled(const Rect &r) { return 2 * area(r); }

int main() {
  std::printf("%d %d %d\\n", area(Rect{3, 4}), scale(5), TWICE(6));
  return 0;
}
`,
  'src/shape.h': `#pragma once

struct Rect {
  int w, h;
};

int area(const Rect &r);
int scale(int v);

// Not used anywhere.
int cube(int v);
`,
  'src/shape.cpp': `#include "shape.h"

int area(const Rect &r) { return r.w * r.h; }
int scale(int v) { return v * 10; }
int cube(int v) { return v * v * v; }
`,
  'src/units.h': `#pragma once

typedef double celsius;

celsius warmer(celsius t);
`,
  'src/units.cpp': `#include "units.h"

celsius warmer(celsius t) { return t + 1.0; }
`,
  'src/clock.h': `#pragma once

inline int ticks(int s) { return s * 60; }
`,
  'src/clock.cpp': `#include "clock.h"
`,
  'src/timer.h': `#pragma once

inline int lap(int t) { return t + 1; }
`,
};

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
const SHIFT = '\uE008';
const RIGHT = '\uE014';

describe('R1 engine rename', { skip: (!CLANGD || !existsSync(ENGINE)) && 'clangd or opcode-refactord missing' }, () => {
  let app;
  let d;
  let ws;

  before(async () => {
    process.env.OPCODE_REFACTORD = ENGINE;
    app = await launch((home) => {
      ws = join(home, 'ws');
      for (const [rel, text] of Object.entries(FILES)) {
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        writeFileSync(join(ws, rel), text);
      }
      const db = ['main.cpp', 'shape.cpp', 'units.cpp', 'clock.cpp'].map((f) => ({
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

  /** F2 at the cursor; wait until clangd has counted the uses in other files. */
  async function inline(newName, ...submit) {
    await waitUntil(
      async () => {
        await d.fire('refactor.renameInline');
        await d.waitFor('.rf-inline-input', { timeout: 5000 });
        const ok = await waitUntil(
          () => d.execute(() => Number(document.querySelector('.rf-inline-count')?.dataset.files ?? -1) > 0),
          { timeout: 5000 },
        ).then(
          () => true,
          () => false,
        );
        if (!ok) await keys(d, Keys.Escape);
        return ok;
      },
      { timeout: 60000, interval: 1000, message: 'clangd did not count the other files' },
    );
    await keys(d, `${CTRL}+a`);
    await d.typeKeys(newName);
    if (submit.length) await keys(d, ...submit);
  }

  const disk = (rel) => (existsSync(join(ws, rel)) ? readFileSync(join(ws, rel), 'utf8') : null);
  /** The text of a file as the editor shows it (open files keep changes unsaved). */
  const shown = async (rel) => {
    await d.run('file.open', { path: join(ws, rel) });
    await waitUntil(async () => (await editorText(d)).length > 0, { message: `${rel} did not render` });
    return editorText(d);
  };

  const previewState = () =>
    d.execute(() => ({
      title: document.querySelector('.rf-name')?.textContent,
      confidence: document.querySelector('.rf-badge')?.dataset.confidence,
      files: [...document.querySelectorAll('.rf-file')].map((e) => e.dataset.path),
      notes: [...document.querySelectorAll('.rf-note')].map((e) => `${e.dataset.code}: ${e.textContent}`),
      flags: [...document.querySelectorAll('.rf-edit')].map((e) => ({
        label: e.querySelector('.rf-flag')?.textContent ?? null,
        checked: e.querySelector('input').checked,
      })),
      options: !!document.querySelector('.rf-options'),
    }));

  it('F2: a Safe rename applies on Enter across files, without the preview, and undoes as one step', async () => {
    await open('src/shape.cpp', 'area(');
    await open('src/main.cpp', 'area(Rect');
    await inline('surface', Keys.Enter);
    await waitUntil(async () => (await editorText(d)).includes('surface(Rect{3, 4})'), {
      timeout: 60000,
      message: 'main.cpp was not renamed',
    });
    assert.equal(await d.execute(() => !!document.querySelector('.rf-preview .rf-name')), false, 'no preview');
    await waitUntil(() => readFileSync(join(ws, 'src/shape.h'), 'utf8').includes('int surface(const Rect &r);'), {
      message: 'the closed header was not written',
    });
    await d.run('refactor.undo');
    await waitUntil(async () => (await editorText(d)).includes('area(Rect{3, 4})'), { message: 'undo failed' });
    await waitUntil(() => readFileSync(join(ws, 'src/shape.h'), 'utf8') === FILES['src/shape.h'], {
      message: 'undo did not restore shape.h',
    });
  });

  it('every occurrence in the file follows the input; Escape restores the file, clean', async () => {
    await open('src/main.cpp', 'area(Rect');
    const dirty = () => d.execute(() => document.querySelectorAll('.dirty').length);
    const dirtyBefore = await dirty();
    await inline('nothing');
    await waitUntil(
      async () => {
        const t = await editorText(d);
        return t.includes('nothing(Rect{3, 4})') && t.includes('2 * nothing(r)');
      },
      { message: 'the occurrences did not follow the input' },
    );
    await keys(d, Keys.Escape);
    await waitUntil(async () => !(await d.execute(() => !!document.querySelector('.rf-inline-input'))), {
      message: 'Escape did not close the input',
    });
    await waitUntil(
      async () => {
        const t = await editorText(d);
        return t.includes('area(Rect{3, 4})') && t.includes('2 * area(r)');
      },
      { message: 'Escape did not restore the occurrences' },
    );
    assert.equal(await dirty(), dirtyBefore, 'the restored file is as clean as before');
  });

  it('a name used in a macro body opens the preview with the flagged edit unchecked', async () => {
    await open('src/main.cpp', 'scale(5)');
    await inline('resize', Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Rename 'scale' to 'resize'/);
    assert.notEqual(s.confidence, 'safe', JSON.stringify(s));
    assert.ok(
      s.notes.some((n) => n.startsWith('macro:')),
      JSON.stringify(s.notes),
    );
    const flagged = s.flags.filter((f) => f.label);
    assert.equal(flagged.length, 1, JSON.stringify(s.flags));
    assert.match(flagged[0].label, /macro/);
    assert.equal(flagged[0].checked, false, 'macro body edits start unchecked');
    assert.ok(s.options, 'engine renames show their options');
    await d.run('refactor.cancelPreview');
    assert.equal(readFileSync(join(ws, 'src/shape.cpp'), 'utf8'), FILES['src/shape.cpp']);
  });

  it('Shift+Enter previews a Safe rename; an option re-plans it', async () => {
    await open('src/main.cpp', 'area(Rect');
    await inline('surface', `${SHIFT}+${Keys.Enter}`);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    let s = await previewState();
    assert.equal(s.confidence, 'safe', JSON.stringify(s));
    assert.equal(s.files.length, 3, JSON.stringify(s.files));
    await d.execute(() => document.querySelector('.rf-options input[data-option="comments"]').click());
    await waitUntil(
      () =>
        d.execute(() => {
          const box = document.querySelector('.rf-options input[data-option="comments"]');
          return box?.checked === true && !box.disabled;
        }),
      { timeout: 60000, message: 'the rename was not planned again with comments' },
    );
    s = await previewState();
    assert.match(s.title, /Rename 'area' to 'surface'/);
    await d.run('refactor.cancelPreview');
    assert.equal(readFileSync(join(ws, 'src/shape.cpp'), 'utf8'), FILES['src/shape.cpp']);
  });
  it('Safe Delete of a used function is blocked and lists the uses', async () => {
    await open('src/main.cpp', 'scale(5)');
    await d.fire('refactor.safeDelete');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Delete 'scale'/);
    assert.ok(
      s.notes.some((n) => n.startsWith('used:') && n.includes('main.cpp')),
      JSON.stringify(s.notes),
    );
    assert.equal(s.options, false, 'no rename options');
    assert.equal(await d.execute(() => !!document.querySelector('[data-action="apply"]:not([disabled])')), false);
    await d.run('refactor.cancelPreview');
  });

  /** A tab of shape.h or shape.cpp shows unsaved changes. */
  const dirtyShape = () =>
    d.execute(() =>
      [...document.querySelectorAll('.dock-tab.dirty')].some((e) => /shape\.(h|cpp)/.test(e.textContent ?? '')),
    );

  it('Alt+Delete deletes an unused function: declaration, definition and comment; undo restores', async () => {
    await open('src/shape.h', 'cube(');
    await keys(d, `${Keys.Alt}+${Keys.Delete}`);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Delete 'cube'/);
    assert.deepEqual(s.files.map((f) => f.split(/[\\/]/).pop()).sort(), ['shape.cpp', 'shape.h'], JSON.stringify(s));
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => !(await shown('src/shape.h')).includes('cube'), {
      message: 'the declaration was not deleted',
    });
    assert.ok(!(await editorText(d)).includes('Not used anywhere'), 'the comment above goes too');
    await waitUntil(async () => !(await shown('src/shape.cpp')).includes('cube'), {
      message: 'the definition was not deleted',
    });
    assert.ok(await dirtyShape(), 'the changed open files are unsaved');
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/shape.cpp')).includes('int cube(int v)'), {
      message: 'undo did not restore the definition',
    });
    await waitUntil(async () => (await shown('src/shape.h')).includes('// Not used anywhere.'), {
      message: 'undo did not restore the declaration',
    });
    // Undo restored the saved text: the files are clean again.
    await waitUntil(async () => !(await dirtyShape()), { message: 'the restored files are still dirty' });
  });

  it('Ctrl+Alt+V extracts the selection to a variable with a suggested name; safe, so applied at once', async () => {
    await open('src/main.cpp', 'scale(5)', 0);
    await keys(d, ...Array.from({ length: 'scale(5)'.length }, () => `${SHIFT}+${RIGHT}`));
    await keys(d, `${CTRL}+${Keys.Alt}+v`);
    const input = await d.waitFor('.palette-input', { timeout: 30000 });
    assert.equal(await d.execute(() => document.querySelector('.palette-input')?.value), 'scale', 'the suggested name');
    await input.click();
    await keys(d, `${CTRL}+a`);
    await d.typeKeys(`scaled${Keys.Enter}`);
    await waitUntil(
      async () => {
        const t = await editorText(d);
        return t.includes('auto scaled = scale(5);') && t.includes('area(Rect{3, 4}), scaled, TWICE(6)');
      },
      { timeout: 60000, message: 'the variable was not extracted' },
    );
    assert.equal(await d.execute(() => !!document.querySelector('.rf-preview .rf-name')), false, 'no preview');
    await d.run('refactor.undo');
    await waitUntil(async () => !(await editorText(d)).includes('scaled'), { message: 'undo failed' });
  });

  it('Ctrl+R Ctrl+I inlines an extracted variable back: the call is as before; undo restores both steps', async () => {
    const call = 'area(Rect{3, 4}), scale(5), TWICE(6)';
    await open('src/main.cpp', 'scale(5)', 0);
    await keys(d, ...Array.from({ length: 'scale(5)'.length }, () => `${SHIFT}+${RIGHT}`));
    await keys(d, `${CTRL}+r`, `${CTRL}+v`);
    await inputBox('scaled');
    await waitUntil(async () => (await editorText(d)).includes('auto scaled = scale(5);'), {
      timeout: 60000,
      message: 'the variable was not extracted',
    });
    // The declaration is on the line the call was on: "  auto scaled = ...".
    const [line] = at('src/main.cpp', 'std::printf', 0);
    await d.run('file.open', { path: join(ws, 'src/main.cpp'), line, column: '  auto '.length + 1 });
    await keys(d, `${CTRL}+r`, `${CTRL}+i`);
    await waitUntil(
      async () => {
        const t = await editorText(d);
        return t.includes(call) && !t.includes('scaled');
      },
      { timeout: 60000, message: 'the variable was not inlined back' },
    );
    assert.equal(await d.execute(() => !!document.querySelector('.rf-preview .rf-name')), false, 'no preview');
    await d.run('refactor.undo');
    await waitUntil(async () => (await editorText(d)).includes('auto scaled = scale(5);'), {
      message: 'undo of the inline failed',
    });
    await d.run('refactor.undo');
    await waitUntil(
      async () => {
        const t = await editorText(d);
        return t.includes(call) && !t.includes('scaled');
      },
      { message: 'undo of the extract failed' },
    );
  });

  it('Ctrl+R Ctrl+I on a typedef inlines it in the header and the source; undo restores both', async () => {
    await open('src/units.cpp', 'celsius t');
    await keys(d, `${CTRL}+r`, `${CTRL}+i`);
    // Applied at once when Safe, else through the preview.
    await waitUntil(
      async () =>
        (await d.execute(() => !!document.querySelector('.rf-preview .rf-name'))) ||
        (await editorText(d)).includes('double warmer(double t)'),
      { timeout: 60000, message: 'neither applied nor previewed' },
    );
    if (await d.execute(() => !!document.querySelector('.rf-preview .rf-name')))
      await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(
      async () => (await shown('src/units.cpp')).includes('double warmer(double t) { return t + 1.0; }'),
      {
        message: 'the source was not inlined',
      },
    );
    await waitUntil(
      async () => {
        const t = await shown('src/units.h');
        return t.includes('double warmer(double t);') && !t.includes('typedef');
      },
      { message: 'the header was not inlined' },
    );
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/units.h')).includes('typedef double celsius;'), {
      message: 'undo did not restore the typedef',
    });
    await waitUntil(async () => (await shown('src/units.cpp')).includes('celsius warmer(celsius t)'), {
      message: 'undo did not restore the source',
    });
  });

  it('Ctrl+R Ctrl+I on a call inlines the function from another file; a macro still uses it, so it is kept', async () => {
    await open('src/main.cpp', 'scale(5)');
    await keys(d, `${CTRL}+r`, `${CTRL}+i`);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Inline 'scale'/);
    assert.deepEqual(
      s.files.map((f) => f.split(/[\\/]/).pop()),
      ['main.cpp'],
      JSON.stringify(s),
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/main.cpp')).includes('area(Rect{3, 4}), 5 * 10, TWICE(6)'), {
      message: 'the call was not inlined',
    });
    assert.ok((await shown('src/shape.cpp')).includes('int scale(int v)'), 'the function is kept');
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/main.cpp')).includes('area(Rect{3, 4}), scale(5), TWICE(6)'), {
      message: 'undo did not restore the call',
    });
  });

  it('Move Definition to Source moves an inline function from the header into its source; undo restores both', async () => {
    await open('src/clock.h', 'ticks(int');
    await d.run('refactor.moveToSource');
    await waitUntil(async () => (await shown('src/clock.cpp')).includes('int ticks(int s) { return s * 60; }'), {
      timeout: 60000,
      message: 'the definition did not arrive in the source',
    });
    await waitUntil(async () => (await shown('src/clock.h')).includes('int ticks(int s);'), {
      message: 'the header did not keep a declaration',
    });
    assert.ok(!(await editorText(d)).includes('inline'), 'inline goes with the body');
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/clock.h')).includes('inline int ticks(int s) { return s * 60; }'), {
      message: 'undo did not restore the header',
    });
    await waitUntil(async () => !(await shown('src/clock.cpp')).includes('ticks'), {
      message: 'undo did not restore the source',
    });
  });

  it('Create Matching Header/Source creates the source of a header in the preview; undo deletes it', async () => {
    await open('src/timer.h', 'lap(int');
    await d.run('refactor.createMatching');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Create timer\.cpp/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(() => (disk('src/timer.cpp') ?? '').includes('int lap(int t) { return t + 1; }'), {
      message: 'the source was not created with the definition',
    });
    await waitUntil(async () => (await shown('src/timer.h')).includes('int lap(int t);'), {
      message: 'the header did not keep a declaration',
    });
    await d.run('refactor.undo');
    await waitUntil(() => disk('src/timer.cpp') === null, { message: 'undo did not delete the source' });
    await waitUntil(async () => (await shown('src/timer.h')).includes('inline int lap(int t) { return t + 1; }'), {
      message: 'undo did not restore the header',
    });
  });

  it('Ctrl+R Ctrl+M extracts the selected return statement to a function; the call is returned', async () => {
    const statement = 'return 2 * area(r);';
    await open('src/main.cpp', statement, 0);
    await keys(d, ...Array.from({ length: statement.length }, () => `${SHIFT}+${RIGHT}`));
    await keys(d, `${CTRL}+r`, `${CTRL}+m`);
    const input = await d.waitFor('.palette-input', { timeout: 30000 });
    await input.click();
    await keys(d, `${CTRL}+a`);
    await d.typeKeys(`twice_area${Keys.Enter}`);
    await waitUntil(
      async () => {
        const t = await editorText(d);
        return t.includes('static int twice_area(const Rect &r) {') && t.includes('{ return twice_area(r); }');
      },
      { timeout: 60000, message: 'the function was not extracted' },
    );
    await d.run('refactor.undo');
    await waitUntil(async () => !(await editorText(d)).includes('twice_area'), { message: 'undo failed' });
  });

  const inputBox = async (text) => {
    const input = await d.waitFor('.palette-input', { timeout: 30000 });
    await input.click();
    await keys(d, `${CTRL}+a`);
    await d.typeKeys(`${text}${Keys.Enter}`);
  };

  it('File > Rename on a header fixes the includes through the preview; the editor follows; undo restores', async () => {
    await open('src/shape.h', 'int area');
    await d.fire('file.rename', { path: join(ws, 'src/shape.h') });
    await inputBox('geometry.h');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Rename src.shape\.h to geometry\.h/);
    assert.deepEqual(
      s.files.map((f) => f.split(/[\\/]/).pop()).sort(),
      ['geometry.h', 'main.cpp', 'shape.cpp', 'shape.h'],
      JSON.stringify(s.files),
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(() => disk('src/geometry.h') === FILES['src/shape.h'] && disk('src/shape.h') === null, {
      message: 'the header was not renamed on disk',
    });
    await waitUntil(async () => (await shown('src/shape.cpp')).includes('#include "geometry.h"'), {
      message: 'shape.cpp does not include geometry.h',
    });
    await waitUntil(
      () =>
        d.execute(() =>
          [...document.querySelectorAll('.dock-tab, [role="tab"]')].some((t) => t.textContent.includes('geometry.h')),
        ),
      { message: 'the editor did not follow the renamed file' },
    );
    await d.run('refactor.undo');
    await waitUntil(() => disk('src/shape.h') === FILES['src/shape.h'] && disk('src/geometry.h') === null, {
      message: 'undo did not restore the header',
    });
    await waitUntil(async () => (await shown('src/shape.cpp')).includes('#include "shape.h"'), {
      message: 'undo did not restore shape.cpp',
    });
  });

  it('Refactor > Move to File moves an inline function to a new header; undo deletes it', async () => {
    await open('src/timer.h', 'lap(int');
    await d.fire('refactor.moveToFile');
    await inputBox('src/laps.h');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Move 'lap' to laps\.h/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(() => (disk('src/laps.h') ?? '').includes('inline int lap(int t) { return t + 1; }'), {
      message: 'the function did not arrive in laps.h',
    });
    await waitUntil(async () => !(await shown('src/timer.h')).includes('lap'), {
      message: 'timer.h still has the function',
    });
    await d.run('refactor.undo');
    await waitUntil(() => disk('src/laps.h') === null, { message: 'undo did not delete laps.h' });
    await waitUntil(async () => (await shown('src/timer.h')).includes('inline int lap(int t)'), {
      message: 'undo did not restore timer.h',
    });
  });

  it('Refactor > Move to Namespace wraps an inline function in the namespace; undo restores it', async () => {
    await open('src/timer.h', 'lap(int');
    await d.fire('refactor.moveToNamespace');
    await inputBox('laps');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Move 'lap' to namespace laps/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/timer.h')).includes('namespace laps {'), {
      message: 'the function was not wrapped',
    });
    await d.run('refactor.undo');
    await waitUntil(async () => !(await shown('src/timer.h')).includes('namespace laps'), {
      message: 'undo did not restore timer.h',
    });
  });

  it('Refactor > Rename or Move File moves a header to another folder with relative includes', async () => {
    await open('src/shape.h', 'int area');
    await d.fire('refactor.renameFile');
    await inputBox('include/shape.h');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const s = await previewState();
    assert.match(s.title, /Move src.shape\.h to include.shape\.h/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(() => disk('include/shape.h') !== null && disk('src/shape.h') === null, {
      message: 'the header was not moved',
    });
    await waitUntil(async () => (await shown('src/shape.cpp')).includes('#include "../include/shape.h"'), {
      message: 'shape.cpp does not include ../include/shape.h',
    });
    await d.run('refactor.undo');
    await waitUntil(() => disk('src/shape.h') === FILES['src/shape.h'] && disk('include/shape.h') === null, {
      message: 'undo did not move the header back',
    });
  });
});

// Verification after apply (ADR-018): a rename that still builds but breaks a
// test (the function reports its own name through __func__) shows the failure
// next to the diff, and Roll back restores every file.
const PROJECT = {
  'CMakeLists.txt': `cmake_minimum_required(VERSION 3.20)
project(geo CXX)
enable_testing()
add_library(shape STATIC src/shape.cpp)
add_executable(names_test tests/names_test.cpp)
target_link_libraries(names_test shape)
add_test(NAME names COMMAND names_test)
`,
  'src/shape.h': `#pragma once

const char *area();
`,
  'src/shape.cpp': `#include "shape.h"

const char *area() { return __func__; }
`,
  'tests/names_test.cpp': `#include <cstring>

#include "../src/shape.h"

int main() { return std::strcmp(area(), "area") == 0 ? 0 : 1; }
`,
};
const CMAKE = existsSync(`${BIN}/cmake.exe`) && existsSync(`${BIN}/g++.exe`);
const ipc = (d, cmd, args) => d.executeAsync((c, a) => window.__TAURI_INTERNALS__.invoke(c, a), cmd, args);

describe('R1 verification after apply', {
  skip: (!CLANGD || !CMAKE || !existsSync(ENGINE)) && 'clangd, CMake/GCC or opcode-refactord missing',
}, () => {
  let app;
  let d;
  let ws;

  before(async () => {
    process.env.OPCODE_REFACTORD = ENGINE;
    app = await launch((home) => {
      ws = join(home, 'geo');
      for (const [rel, text] of Object.entries(PROJECT)) {
        mkdirSync(dirname(join(ws, rel)), { recursive: true });
        writeFileSync(join(ws, rel), text);
      }
      writeSettings(home, {
        'workspace.lastFolder': ws,
        'build.architecture': 'x64',
        'refactor.verification': { rename: 'test' },
      });
    });
    d = app.driver;
    const reports = await ipc(d, 'toolchains_detect', { hints: { searchDefaults: true } });
    const env = reports.find(
      (r) => r.environment.root?.toLowerCase().endsWith('msys64') && r.environment.subsystem === 'ucrt64',
    );
    assert.ok(env, JSON.stringify(reports.map((x) => [x.environment.root, x.environment.subsystem])));
    const r = await ipc(d, 'toolchains_validate', { args: { environmentId: env.environment.id, skipped: [] } });
    assert.equal(r.config.status, 'ready');
  });

  after(async () => {
    await app?.close();
  });

  async function buildResult(command) {
    await d.execute(() => document.querySelector('[data-build-result]')?.removeAttribute('data-build-result'));
    await d.fire(command);
    await waitUntil(
      () => d.execute(() => document.querySelector('[data-build-result]')?.getAttribute('data-build-result') ?? null),
      { timeout: 180_000, interval: 300, message: `${command} did not finish` },
    );
    return d.execute(() => document.querySelector('[data-build-result]').getAttribute('data-build-result'));
  }

  it('a rename that breaks a test is shown with Roll back, which restores every file', async () => {
    const text = PROJECT['src/shape.cpp'];
    const i = text.indexOf('area(');
    const line = text.slice(0, i).split('\n').length;
    await d.run('file.open', { path: join(ws, 'src/shape.cpp'), line, column: 14 });
    await d.waitFor('.monaco-editor', { timeout: 20000 });
    assert.equal(await buildResult('build.test'), 'ok', 'the tests pass before the refactoring');

    await waitUntil(
      async () => {
        await d.fire('refactor.renameInline');
        await d.waitFor('.rf-inline-input', { timeout: 5000 });
        const ok = await waitUntil(
          () => d.execute(() => Number(document.querySelector('.rf-inline-count')?.dataset.files ?? -1) > 0),
          { timeout: 5000 },
        ).then(
          () => true,
          () => false,
        );
        if (!ok) await keys(d, Keys.Escape);
        return ok;
      },
      { timeout: 90000, interval: 1000, message: 'clangd did not count the other files' },
    );
    await keys(d, `${CTRL}+a`);
    await d.typeKeys('surface');
    await keys(d, `${SHIFT}+${Keys.Enter}`);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 60000 })).click();

    const rollback = await d.waitFor('[data-action="rollback"]', { timeout: 240_000 }).catch(async (e) => {
      const toasts = await d.execute(() =>
        [...document.querySelectorAll('.notification, .toast')].map((t) => t.textContent),
      );
      throw new Error(`${e.message}; notifications: ${JSON.stringify(toasts)}`);
    });
    const notes = await d.execute(() =>
      [...document.querySelectorAll('.rf-verify .rf-note')].map((e) => e.textContent),
    );
    assert.ok(
      notes.some((n) => n.includes('Test failed: names')),
      JSON.stringify(notes),
    );
    assert.match(readFileSync(join(ws, 'tests/names_test.cpp'), 'utf8'), /strcmp\(surface\(\)/, 'saved for the build');
    await rollback.click();
    for (const rel of ['src/shape.h', 'src/shape.cpp', 'tests/names_test.cpp']) {
      await waitUntil(() => readFileSync(join(ws, rel), 'utf8') === PROJECT[rel], {
        timeout: 15000,
        message: `Roll back did not restore ${rel}`,
      });
    }
    await waitUntil(async () => !(await d.execute(() => !!document.querySelector('[data-action="rollback"]'))), {
      message: 'the preview did not close after rolling back',
    });
  });
});
