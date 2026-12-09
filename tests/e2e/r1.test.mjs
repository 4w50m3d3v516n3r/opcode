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
`,
  'src/shape.cpp': `#include "shape.h"

int area(const Rect &r) { return r.w * r.h; }
int scale(int v) { return v * 10; }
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
      const db = ['main.cpp', 'shape.cpp'].map((f) => ({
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
    const t = await editorText(d);
    assert.ok(t.includes('area(Rect{3, 4})') && t.includes('2 * area(r)'), t);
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
      () => d.execute(() => document.querySelector('.rf-options input[data-option="comments"]')?.checked === true),
      { timeout: 60000, message: 'the rename was not planned again with comments' },
    );
    s = await previewState();
    assert.match(s.title, /Rename 'area' to 'surface'/);
    await d.run('refactor.cancelPreview');
    assert.equal(readFileSync(join(ws, 'src/shape.cpp'), 'utf8'), FILES['src/shape.cpp']);
  });
});
