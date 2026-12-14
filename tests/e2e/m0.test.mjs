// M0 acceptance: shell, command bus, palette, settings, theming, plugin host,
// plus failure paths (invalid manifest, crashing plugin).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  centerOf,
  chooseMenuItem,
  drag,
  Keys,
  launch,
  menuLabels,
  pointer,
  pressAlt,
  runFromMenu,
  toastTexts,
  waitUntil,
  writePlugin,
} from './harness.mjs';

const themeKind = (d) => d.execute(() => document.documentElement.dataset.themeKind);

describe('M0 shell', () => {
  let app;
  let d;

  before(async () => {
    app = await launch((home) => {
      // Failure path 1: an invalid manifest must be reported, not break startup.
      writePlugin(home, 'broken', { id: 'broken', name: 'Broken', version: 'not-semver', engine: '^0.2.0' });
      // Failure path 2: a plugin whose worker crashes.
      writePlugin(
        home,
        'crashy',
        {
          id: 'crashy',
          name: 'Crashy',
          version: '0.0.1',
          engine: '^0.2.0',
          main: 'main.js',
          activationEvents: ['onCommand:crashy.boom'],
          contributes: { commands: [{ id: 'crashy.boom', title: 'Crash The Worker', category: 'Crashy' }] },
        },
        {
          'main.js':
            'export function activate(api){ api.commands.registerCommand("crashy.boom", () => { setTimeout(() => { throw new Error("boom from crashy"); }); return 1; }); }',
        },
      );
    });
    d = app.driver;
  });

  after(async () => {
    await app?.close();
  });

  it('boots into the welcome page with the default theme', async () => {
    await d.waitFor('.welcome');
    assert.equal(await themeKind(d), 'dark');
    assert.match(await (await d.$('.statusbar')).text(), /Opcode Dark/);
  });

  it('runs a plugin command from the Tools menu with lazy activation', async () => {
    await runFromMenu(d, 'Tools', 'Hello', 'Say Hello');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('Hello from a plugin')), {
      message: 'hello notification did not appear',
    });
  });

  it('switches theme and persists it to settings.json', async () => {
    await runFromMenu(d, 'Tools', 'Color Theme…');
    const input = await d.waitFor('.palette-input');
    await input.type('light');
    await input.type(Keys.Enter);
    await waitUntil(async () => (await themeKind(d)) === 'light', { message: 'theme did not switch to light' });
    await waitUntil(
      async () => {
        try {
          return (
            JSON.parse(readFileSync(join(app.home, 'settings.json'), 'utf8'))['workbench.colorTheme'] === 'opcode-light'
          );
        } catch {
          return false;
        }
      },
      { message: 'theme was not persisted' },
    );
  });

  it('has real menus and toolbars, and no command palette', async () => {
    const menus = await d.execute(() => [...document.querySelectorAll('.menubar-item')].map((b) => b.textContent));
    assert.deepEqual(menus, ['File', 'Edit', 'View', 'Project', 'Build', 'Debug', 'Tools', 'Window', 'Help']);
    const toolbars = await d.execute(() =>
      [...document.querySelectorAll('.toolbar-tray [role="toolbar"]')].map((t) => t.getAttribute('aria-label')),
    );
    assert.deepEqual(toolbars, ['Standard', 'Build', 'Debug']);
    assert.ok(await d.execute(() => !document.querySelector('.tb-search, .activitybar')));
    // Tools > Options opens the settings (a core, a UI and a plugin command each have a menu item).
    await runFromMenu(d, 'Tools', 'Options…');
    await d.waitFor('.settings-panel');
    // Alt+H opens the Help menu; Escape twice leaves the menu bar.
    await pressAlt(d, 'h');
    await d.waitFor('.menu-popup [data-command="help.about"]', { timeout: 3000 });
    await d.typeKeys(Keys.Escape);
    await d.typeKeys(Keys.Escape);
    await waitUntil(async () => d.execute(() => !document.querySelector('.menu-popup')), {
      message: 'menu stayed open',
    });
    // View > Toolbars hides one; it comes back.
    await runFromMenu(d, 'View', 'Toolbars', 'Build');
    await waitUntil(async () => d.execute(() => !document.querySelector('[data-toolbar="build"]')));
    await runFromMenu(d, 'View', 'Toolbars', 'Build');
    await d.waitFor('[data-toolbar="build"]');
  });

  it('moves windows between the docks with the mouse', async () => {
    const places = () =>
      d.execute(() =>
        Object.fromEntries(
          [...document.querySelectorAll('[data-tab]')].map((t) => [
            t.dataset.panel,
            `${t.closest('[data-zone]').dataset.zone} ${t.closest('[data-group]').dataset.group}`,
          ]),
        ),
      );
    const tab = (id) => centerOf(d, `[data-panel="${id}"] .dock-tab-label`);
    const before = await places();
    assert.match(before.output, /^bottom/);

    // Escape leaves everything where it is.
    await drag(d, await tab('output'), () => centerOf(d, '[data-guide="right"]'), { cancel: true });
    assert.deepEqual(await places(), before);
    assert.ok(await d.execute(() => !document.querySelector('.dock-guide')), 'the dock guide is still there');

    // With the dock guide, to a dock that is not showing yet.
    await drag(d, await tab('output'), () => centerOf(d, '[data-guide="right"]'));
    assert.match((await places()).output, /^right/);

    // Onto the tabs of another dock, in front of the first one.
    await drag(d, await tab('output'), () =>
      d.execute(() => {
        const r = document.querySelector('[data-zone="left"] [data-tab]').getBoundingClientRect();
        return { x: Math.round(r.left + 4), y: Math.round(r.top + r.height / 2) };
      }),
    );
    const first = await d.execute(() => document.querySelector('[data-zone="left"] [data-tab]').dataset.panel);
    assert.equal(first, 'output');

    // Onto a window of another dock: next to it.
    await drag(d, await tab('output'), () => centerOf(d, '[data-zone="bottom"] .dock-body'));
    assert.match((await places()).output, /^bottom/);

    // A click on a tab is still a click.
    const p = await tab('explorer');
    await pointer(d, p.x, p.y, 0);
    await waitUntil(async () => d.execute(() => !!document.querySelector('.dock-tab.active[data-panel="explorer"]')));
  });

  it('clears the output panels with the button and the context menu', async () => {
    const lines = () => d.execute(() => document.querySelectorAll('.output-lines .out-line').length);
    await d.run('workbench.showOutput');
    await waitUntil(async () => (await lines()) > 0, { message: 'the Output is empty' });
    const p = await centerOf(d, '.output-lines');
    await pointer(d, p.x, p.y, 2);
    await waitUntil(async () => (await menuLabels(d)).length > 0, { message: 'no context menu' });
    assert.deepEqual(await menuLabels(d), ['!Copy', 'Clear']);
    await chooseMenuItem(d, 'Clear');
    await waitUntil(async () => (await lines()) === 0, { message: 'the Output was not cleared' });

    const shown = () => d.execute(() => document.querySelector('.dbg-console-body').textContent);
    await d.run('debug.showConsole');
    await d.fire('debug.attach', { pid: 0x7ffffffc }); // no such process: the console says so
    // Attaching fails; what GDB says about it must be there before the Clear.
    let last = '';
    await waitUntil(
      async () => {
        const before = last;
        last = await shown();
        await new Promise((r) => setTimeout(r, 500));
        return last !== '' && last === before;
      },
      { message: 'the Debug Console is empty', timeout: 20000 },
    );
    await d.run('notifications.clearAll'); // the error lies over the button
    const clear = await centerOf(d, '[aria-label="Clear Debug Console"]');
    await pointer(d, clear.x, clear.y, 0);
    await waitUntil(async () => (await shown()) === '', { message: 'the Debug Console was not cleared' });
  });

  it('reports an invalid plugin manifest without breaking startup', async () => {
    await runFromMenu(d, 'View', 'Plugins');
    const problem = await d.waitFor('.plugin-problem');
    assert.match(await problem.text(), /broken[\s\S]*not semver/);
  });

  it('isolates a crashing plugin and the shell stays responsive', async () => {
    await runFromMenu(d, 'Tools', 'Crashy', 'Crash The Worker');
    await waitUntil(async () => (await toastTexts(d)).some((t) => /Crashy.*crashed/.test(t)), {
      message: 'crash notification did not appear',
    });
    await runFromMenu(d, 'Tools', 'Hello', 'Say Hello');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('Hello from a plugin')), {
      message: 'shell did not respond after the crash',
    });
  });
});
