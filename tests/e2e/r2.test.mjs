// Refactoring R2 (docs/specs/REFACTORING_SPEC.md §5, ADR-023): Change
// Signature through its dialog, by keyboard, then the preview: applying
// changes the header, the definition and every call; undo restores them;
// unchecking one call site makes the plan partial (Unsafe). Needs the real
// opcode-refactord (npm run build:refactord -- --testing), clangd and GCC in
// C:\msys64\ucrt64.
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
  'src/geometry.h': `#pragma once

int scale(int value, int factor);
`,
  'src/geometry.cpp': `#include "geometry.h"

int product(int a, int b) { return a * b; }

int scale(int value, int factor) { return value * factor; }
`,
  'src/units.h': `#pragma once

class Units {
public:
  int toMillis(int seconds) const { return seconds * 1000; }
};
`,
  'src/point.h': `#pragma once

struct Point {
  int x = 0;
  int y = 0;
};
`,
  'src/macros.h': `#pragma once

#define TWICE(x) ((x) * 2)
`,
  'src/main.cpp': `#include <cstdio>

#include "geometry.h"
#include "macros.h"
#include "point.h"
#include "units.h"

int main() {
  int a = scale(2, 3);
  int b = scale(a, 10);
  Point pt;
  pt.x = b;
  std::printf("%d %d %d %d\\n", a, b, Units().toMillis(b), pt.x);
  return TWICE(a) - 12;
}
`,
};

function at(rel, needle) {
  const text = FILES[rel];
  const i = text.indexOf(needle);
  assert.ok(i >= 0, `${needle} not in ${rel}`);
  const before = text.slice(0, i + 1);
  return [before.split('\n').length, i + 1 - before.lastIndexOf('\n')];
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
const TAB = '\uE004';
const SPACE = '\uE00D';

describe('R2 change signature', {
  skip: (!CLANGD || !existsSync(ENGINE)) && 'clangd or opcode-refactord missing',
}, () => {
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
      const db = ['main.cpp', 'geometry.cpp'].map((f) => ({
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

  const open = async (rel, needle) => {
    const [line, column] = at(rel, needle);
    await d.run('file.open', { path: join(ws, rel), line, column });
    await waitUntil(async () => (await editorText(d)).length > 0, { message: `editor for ${rel} did not render` });
  };
  const disk = (rel) => readFileSync(join(ws, rel), 'utf8');
  const shown = async (rel) => {
    await d.run('file.open', { path: join(ws, rel) });
    await waitUntil(async () => (await editorText(d)).length > 0, { message: `${rel} did not render` });
    return editorText(d);
  };
  const dialog = () =>
    d.execute(() => ({
      title: document.querySelector('.sig-title')?.textContent,
      meta: document.querySelector('.sig-meta')?.textContent,
      names: [...document.querySelectorAll('.sig-table tbody tr')].map((r) => r.querySelector('input')?.value),
      preview: document.querySelector('.sig-preview')?.textContent,
      error: document.querySelector('.sig-error')?.textContent,
      focus: document.activeElement?.getAttribute('aria-label'),
    }));
  const openDialog = async () => {
    await open('src/main.cpp', 'scale(2');
    await d.fire('refactor.changeSignature');
    await d.waitFor('.sig-dialog', { timeout: 60000 });
    await waitUntil(async () => (await dialog()).focus === 'Name of parameter 1', {
      message: 'the first parameter is not focused',
    });
  };

  it('the dialog, by keyboard: reorder and add a parameter, preview, apply to every file, undo', async () => {
    await openDialog();
    let s = await dialog();
    assert.equal(s.title, 'Change Signature: scale');
    assert.match(s.meta, /2 calls found/);
    assert.deepEqual(s.names, ['value', 'factor']);
    assert.equal(s.error, 'Change the signature first.');

    await keys(d, `${Keys.Alt}+${Keys.ArrowDown}`); // value below factor
    await keys(d, `${Keys.Alt}+a`); // a new parameter, focused
    await d.typeKeys('offset');
    await keys(d, TAB, TAB); // its type (int), then its default
    await d.typeKeys('0');
    s = await dialog();
    assert.deepEqual(s.names, ['factor', 'value', 'offset']);
    assert.equal(s.preview, 'int scale(int factor, int value, int offset = 0)');
    assert.equal(s.error, '');

    await keys(d, Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.equal(await d.execute(() => !!document.querySelector('.sig-dialog')), false, 'the dialog closed');
    assert.match(await d.execute(() => document.querySelector('.rf-name')?.textContent), /signature of 'scale'/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/main.cpp')).includes('scale(3, 2)'), {
      message: 'main.cpp calls were not reordered',
    });
    await waitUntil(() => disk('src/geometry.h').includes('int scale(int factor, int value, int offset = 0);'), {
      message: 'the header was not changed',
    });
    await waitUntil(
      async () => (await shown('src/geometry.cpp')).includes('int scale(int factor, int value, int offset)'),
      {
        message: 'the definition was not changed',
      },
    );
    await d.run('refactor.undo');
    await waitUntil(() => disk('src/geometry.h') === FILES['src/geometry.h'], {
      message: 'undo did not restore the header',
    });
    await waitUntil(async () => (await shown('src/main.cpp')).includes('scale(2, 3)'), {
      message: 'undo did not restore the calls',
    });
  });

  it('Escape closes the dialog; an unchecked call site makes the plan partial and Unsafe', async () => {
    await openDialog();
    await keys(d, Keys.Escape);
    await waitUntil(() => d.execute(() => !document.querySelector('.sig-dialog')), {
      message: 'Escape did not close it',
    });

    await openDialog();
    await keys(d, `${Keys.Alt}+a`);
    await d.typeKeys('mode');
    // Its value at the calls: a literal.
    await d.execute(() => {
      const select = document.querySelector('select[aria-label="Value of parameter 3 at the calls"]');
      select.value = 'literal';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await d.waitFor('input[aria-label="Value of parameter 3"]');
    await d.execute(() => document.querySelector('input[aria-label="Value of parameter 3"]').focus());
    await d.typeKeys('7');
    assert.equal((await dialog()).preview, 'int scale(int value, int factor, int mode)');
    await keys(d, Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    const confidence = () => d.execute(() => document.querySelector('.rf-badge')?.dataset.confidence);
    await waitUntil(async () => (await confidence()) !== undefined, { message: 'no confidence badge' });
    assert.notEqual(await confidence(), 'unsafe');
    // Uncheck the edit of one call in main.cpp.
    await d.execute(() => {
      const call = [...document.querySelectorAll('.rf-edit')].find((e) => e.textContent.includes(', 7'));
      call.querySelector('input').click();
    });
    await waitUntil(async () => (await confidence()) === 'unsafe', { message: 'the partial plan is not Unsafe' });
    const notes = await d.execute(() => [...document.querySelectorAll('.rf-note')].map((e) => e.dataset.code));
    assert.ok(notes.includes('partial'), `notes: ${notes}`);
    await (await d.waitFor('[data-action="cancel"]')).click();
    assert.equal(disk('src/main.cpp'), FILES['src/main.cpp'], 'nothing was applied');
  });

  it('Introduce Parameter Object, by keyboard: both parameters into a struct, applied and undone', async () => {
    await open('src/main.cpp', 'scale(2');
    await d.fire('refactor.introduceParameterObject');
    await d.waitFor('.sig-dialog', { timeout: 60000 });
    const state = () =>
      d.execute(() => ({
        title: document.querySelector('.sig-title')?.textContent,
        preview: document.querySelector('.sig-preview')?.textContent,
        error: document.querySelector('.sig-error')?.textContent,
      }));
    await waitUntil(async () => (await d.execute(() => document.activeElement?.type)) === 'checkbox', {
      message: 'the first parameter is not focused',
    });
    assert.equal((await state()).error, 'Choose the parameters that go into the struct.');
    await keys(d, SPACE, TAB, SPACE); // value and factor
    const s = await state();
    assert.equal(s.title, 'Introduce Parameter Object: scale');
    assert.equal(s.preview, 'struct ScaleArgs { int value; int factor; };\nint scale(const ScaleArgs &args)');
    assert.equal(s.error, '');
    await keys(d, Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(
      await d.execute(() => document.querySelector('.rf-name')?.textContent),
      /parameter object 'ScaleArgs'/,
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(() => disk('src/geometry.h').includes('int scale(const ScaleArgs &args);'), {
      message: 'the header was not changed',
    });
    assert.match(disk('src/geometry.h'), /struct ScaleArgs \{\n {2}int value;\n {2}int factor;\n\};/);
    await waitUntil(async () => (await shown('src/main.cpp')).includes('scale(ScaleArgs{2, 3})'), {
      message: 'the calls do not build the struct',
    });
    await waitUntil(async () => (await shown('src/geometry.cpp')).includes('return args.value * args.factor;'), {
      message: 'the body does not read the struct',
    });
    await d.run('refactor.undo');
    await waitUntil(() => disk('src/geometry.h') === FILES['src/geometry.h'], {
      message: 'undo did not restore the header',
    });
  });

  /** Labels of the innermost open menu; `!` marks the disabled ones. */
  const menuLabels = () =>
    d.execute(() => {
      const popups = [...document.querySelectorAll('.menu-popup')];
      return [...(popups.at(-1)?.querySelectorAll('.menu-item') ?? [])].map(
        (e) => (e.classList.contains('disabled') ? '!' : '') + e.querySelector('.menu-label').textContent,
      );
    });
  const pointer = async (x, y, button, double = false) => {
    const click = [
      { type: 'pointerDown', button },
      { type: 'pointerUp', button },
    ];
    await d.cmd('POST', '/actions', {
      actions: [
        {
          type: 'pointer',
          id: 'mouse',
          parameters: { pointerType: 'mouse' },
          actions: [{ type: 'pointerMove', origin: 'viewport', x, y }, ...click, ...(double ? click : [])],
        },
      ],
    });
    await d.cmd('DELETE', '/actions');
  };
  /** The middle of the menu item `label`, or of the word `label` in the editor. */
  const middleOf = (label, inMenu) =>
    d.execute(
      (text, menu) => {
        if (menu) {
          const item = [...document.querySelectorAll('.menu-popup .menu-item')].find(
            (e) => e.querySelector('.menu-label').textContent === text,
          );
          const r = item?.getBoundingClientRect();
          return r && { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        const walker = document.createTreeWalker(document.querySelector('.editor-view .view-lines'), 4);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.data.indexOf(text);
          if (i < 0) continue;
          const range = document.createRange();
          range.setStart(n, i);
          range.setEnd(n, i + text.length);
          const r = range.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
        return null;
      },
      label,
      inMenu,
    );
  const contextMenu = async (word) => {
    const p = await middleOf(word, false);
    assert.ok(p, `${word} is not on screen`);
    await pointer(p.x, p.y, 2);
    await d.waitFor('.menu-popup');
  };
  const choose = async (label) => {
    const p = await middleOf(label, true);
    assert.ok(p, `no '${label}' in ${(await menuLabels()).join(', ')}`);
    await pointer(p.x, p.y, 0);
  };
  const closeMenu = async () => {
    for (let i = 0; i < 2; i++) await keys(d, Keys.Escape);
    await waitUntil(() => d.execute(() => !document.querySelector('.menu-popup')), { message: 'the menu stays open' });
  };

  it('right-click > Refactor lists what applies to the name under the mouse, and starts it', async () => {
    await open('src/units.h', 'class Units');
    await waitUntil(async () => (await editorText(d)).includes('class Units'), { message: 'units.h is not shown' });
    let top;
    await waitUntil(
      // Until clangd has parsed the file, every refactoring of a name is listed.
      async () => {
        await contextMenu('toMillis');
        top = await menuLabels();
        await choose('Refactor');
        await waitUntil(() => d.execute(() => document.querySelectorAll('.menu-popup').length === 2));
        const known = !(await menuLabels()).includes('Macro to Function');
        if (!known) await closeMenu();
        return known;
      },
      { timeout: 60000, interval: 1000, message: 'the menu does not know what toMillis is' },
    );
    assert.deepEqual(top, [
      'Go to Definition',
      'Go to Declaration',
      'Find All References',
      'Peek Definition',
      'Quick Fixes and Refactorings…',
      'Rename Symbol…',
      'Refactor',
      'Change All Occurrences',
      'Cut',
      'Copy',
      'Paste',
      'Format Document',
      'Command Palette',
    ]);
    assert.deepEqual(await menuLabels(), [
      '!Extract Function…',
      '!Extract Variable…',
      'Change Signature…',
      'Introduce Parameter Object…',
      'Make Static',
      'Make Const',
      'Convert to Free Function',
      'Extract Interface…',
      'Extract Superclass…',
      'Extract Class…',
      'Pull Members Up…',
      'Push Members Down…',
      'Move Definition to Source',
      'Safe Delete',
      'Create Matching Header/Source',
      'Rename or Move File…',
    ]);
    await choose('Make Static');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(await d.execute(() => document.querySelector('.rf-name')?.textContent), /Make 'toMillis' static/);
    await d.run('refactor.cancelPreview');
  });

  it('a right-click in the selection keeps it: Extract Function is there', async () => {
    await open('src/main.cpp', 'scale(2');
    await waitUntil(async () => (await editorText(d)).includes('int main'), { message: 'main.cpp is not shown' });
    const p = await middleOf('scale', false);
    await pointer(p.x, p.y, 0, true);
    await contextMenu('scale');
    await choose('Refactor');
    await waitUntil(async () => (await menuLabels())[0] === 'Extract Function…', {
      message: 'Extract Function is not enabled',
    });
    await closeMenu();
  });

  it('Shift+F10 opens the menu at the cursor; its access keys start a refactoring', async () => {
    await open('src/main.cpp', 'scale(2');
    await waitUntil(() => d.execute(() => !!document.activeElement?.closest('.monaco-editor')));
    await keys(d, '\uE008+\uE03A');
    await d.waitFor('.menu-popup');
    await keys(d, 'r');
    await waitUntil(() => d.execute(() => document.querySelectorAll('.menu-popup').length === 2), {
      message: 'R did not open the Refactor submenu',
    });
    await keys(d, 'g');
    await d.waitFor('.sig-dialog', { timeout: 60000 });
    await keys(d, Keys.Escape);
    await waitUntil(() => d.execute(() => !document.querySelector('.sig-dialog')));
  });

  it('right-click > Go to Definition opens the definition', async () => {
    await open('src/main.cpp', 'int main');
    await waitUntil(async () => (await editorText(d)).includes('int main'), { message: 'main.cpp is not shown' });
    await contextMenu('scale');
    await choose('Go to Definition');
    await waitUntil(async () => (await editorText(d)).includes('return value * factor'), {
      message: 'the definition did not open',
    });
  });

  it('Ctrl+. lists the refactorings of the engine, also after a preview was closed', async () => {
    await open('src/units.h', 'toMillis');
    await waitUntil(async () => (await editorText(d)).includes('class Units'), { message: 'units.h is not shown' });
    await d.run('editor.action', { id: 'editor.action.quickFix' });
    const rows = () =>
      d.execute(() => [...document.querySelectorAll('.action-widget .monaco-list-row')].map((e) => e.textContent));
    // Blank rows came from a hover factory that died with a closed preview.
    await waitUntil(async () => (await rows()).some((t) => t.includes('Make Static')), {
      message: 'Ctrl+. has no Make Static',
    });
    assert.ok((await rows()).some((t) => t.includes('Change Signature…')));
    await keys(d, Keys.Escape);
  });

  it('the Refactor list (Ctrl+Shift+R) has the refactorings of the engine', async () => {
    await open('src/units.h', 'toMillis');
    await d.fire('refactor.quickActions');
    await d.waitFor('.palette-item');
    const items = await d.execute(() => [...document.querySelectorAll('.palette-item')].map((e) => e.textContent));
    for (const label of ['Rename Symbol…', 'Change Signature…', 'Make Static', 'Extract Interface…', 'Safe Delete'])
      assert.ok(
        items.some((t) => t.includes(label)),
        `${label} is missing: ${items.join(', ')}`,
      );
    await keys(d, Keys.Escape);
  });

  it('Refactor > Class Members > Make Static: the const goes, static comes, undo restores it', async () => {
    await open('src/units.h', 'toMillis');
    await d.fire('refactor.makeStatic');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(await d.execute(() => document.querySelector('.rf-name')?.textContent), /Make 'toMillis' static/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(
      async () => (await shown('src/units.h')).includes('static int toMillis(int seconds) { return seconds * 1000; }'),
      { message: 'toMillis was not made static' },
    );
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/units.h')).includes('int toMillis(int seconds) const {'), {
      message: 'undo did not restore units.h',
    });
  });

  it('Class Members > Convert to Free Function: the member leaves the class, the call takes the object', async () => {
    await open('src/units.h', 'toMillis');
    await d.fire('refactor.toFreeFunction');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(
      await d.execute(() => document.querySelector('.rf-name')?.textContent),
      /'toMillis' to a free function/,
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(
      async () =>
        (await shown('src/units.h')).includes(
          'inline int toMillis(const Units &self, int seconds) { return seconds * 1000; }',
        ),
      { message: 'toMillis did not leave the class' },
    );
    await waitUntil(async () => (await shown('src/main.cpp')).includes('toMillis(Units(), b)'), {
      message: 'the call does not pass the object',
    });
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/units.h')).includes('int toMillis(int seconds) const {'), {
      message: 'undo did not restore units.h',
    });
  });

  it('Class Members > Encapsulate Field: the dialog names the accessors; uses go through them', async () => {
    await open('src/point.h', 'x = 0');
    await d.fire('refactor.encapsulateField');
    await d.waitFor('.sig-dialog', { timeout: 30000 });
    const preview = await d.execute(() => document.querySelector('.sig-preview')?.textContent);
    assert.equal(preview, 'x() const, setX(value); private x_');
    await keys(d, Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(await d.execute(() => document.querySelector('.rf-name')?.textContent), /Encapsulate field 'x'/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/main.cpp')).includes('pt.setX(b);'), {
      message: 'the assignment does not go through the setter',
    });
    assert.ok((await shown('src/main.cpp')).includes('pt.x()'), 'the read goes through the getter');
    await waitUntil(async () => (await shown('src/point.h')).includes('int x() const { return x_; }'), {
      message: 'the getter is missing',
    });
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/point.h')).includes('  int x = 0;'), {
      message: 'undo did not restore point.h',
    });
  });

  it('Class Members > Extract Interface: the member at the cursor is chosen; the class derives from the interface', async () => {
    await open('src/units.h', 'toMillis(int');
    await d.fire('refactor.extractInterface');
    await d.waitFor('.sig-dialog', { timeout: 30000 });
    const checked = await d.execute(() => [...document.querySelectorAll('.sig-members input')].map((i) => i.checked));
    assert.deepEqual(checked, [true]);
    await keys(d, Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(
      await d.execute(() => document.querySelector('.rf-name')?.textContent),
      /Extract interface 'IUnits' from 'Units'/,
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/units.h')).includes('class Units : public IUnits {'), {
      message: 'Units does not derive from IUnits',
    });
    const text = await shown('src/units.h');
    assert.ok(text.includes('virtual int toMillis(int seconds) const = 0;'), 'the interface declares it');
    assert.ok(text.includes('const override { return'), 'the member overrides it');
    await d.run('refactor.undo');
    await waitUntil(async () => !(await shown('src/units.h')).includes('IUnits'), {
      message: 'undo did not restore units.h',
    });
  });

  it('Replace Literal with Constant: named in the dialog, this literal only, applied and undone', async () => {
    await open('src/main.cpp', '10);');
    await d.fire('refactor.introduceConstant');
    await d.waitFor('.sig-dialog', { timeout: 30000 });
    await d.typeKeys('kFactor'); // the default name is selected
    await d.execute(() => {
      const radio = [...document.querySelectorAll('.sig-members input[type="radio"]')][0];
      radio.click();
    });
    await keys(d, Keys.Enter);
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(
      await d.execute(() => document.querySelector('.rf-name')?.textContent),
      /Introduce constant 'kFactor'/,
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/main.cpp')).includes('scale(a, kFactor);'), {
      message: 'the literal was not replaced',
    });
    assert.ok((await shown('src/main.cpp')).includes('constexpr int kFactor = 10;'), 'the constant is declared');
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/main.cpp')).includes('scale(a, 10);'), {
      message: 'undo did not restore main.cpp',
    });
  });

  it('Macros and C Linkage > Macro to Function: the #define becomes an inline function, the call stays', async () => {
    await open('src/macros.h', 'TWICE(x)');
    await d.fire('refactor.macroToFunction');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(
      await d.execute(() => document.querySelector('.rf-name')?.textContent),
      /Convert macro 'TWICE' to a function/,
    );
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(
      async () => (await shown('src/macros.h')).includes('inline int TWICE(int x) { return ((x) * 2); }'),
      { message: 'the macro did not become a function' },
    );
    assert.ok((await shown('src/main.cpp')).includes('return TWICE(a) - 12;'), 'the call stays');
    await d.run('refactor.undo');
    await waitUntil(async () => (await shown('src/macros.h')).includes('#define TWICE(x)'), {
      message: 'undo did not restore macros.h',
    });
  });

  it('Macros and C Linkage > Make Definitions File-Local: a helper no other file uses becomes static', async () => {
    await open('src/geometry.cpp', 'product(int');
    await d.fire('refactor.makeFileLocal');
    await d.waitFor('.rf-preview .rf-name', { timeout: 60000 });
    assert.match(await d.execute(() => document.querySelector('.rf-name')?.textContent), /Make 'product' file-local/);
    await (await d.waitFor('[data-action="apply"]:not([disabled])', { timeout: 30000 })).click();
    await waitUntil(async () => (await shown('src/geometry.cpp')).includes('static int product(int a, int b)'), {
      message: 'product did not become static',
    });
    const after = await shown('src/geometry.cpp');
    assert.ok(
      after.includes('int scale(int value') && !after.includes('static int scale'),
      'scale (declared in the header) stays',
    );
    await d.run('refactor.undo');
    await waitUntil(async () => !(await shown('src/geometry.cpp')).includes('static'), {
      message: 'undo did not restore geometry.cpp',
    });
  });
});
