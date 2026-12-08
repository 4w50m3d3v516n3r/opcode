// M0 acceptance: shell, command bus, palette, settings, theming, plugin host,
// plus failure paths (invalid manifest, crashing plugin).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Keys, launch, pressAlt, runFromMenu, toastTexts, waitUntil, writePlugin } from './harness.mjs';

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
