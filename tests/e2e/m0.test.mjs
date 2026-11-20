// M0 acceptance: shell, command bus, palette, settings, theming, plugin host,
// plus failure paths (invalid manifest, crashing plugin).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Keys, launch, runFromPalette, toastTexts, waitUntil, writePlugin } from './harness.mjs';

const themeKind = (d) => d.execute(() => document.documentElement.dataset.themeKind);

describe('M0 shell', () => {
  let app;
  let d;

  before(async () => {
    app = await launch((home) => {
      // Failure path 1: an invalid manifest must be reported, not break startup.
      writePlugin(home, 'broken', { id: 'broken', name: 'Broken', version: 'not-semver', engine: '^0.1.0' });
      // Failure path 2: a plugin whose worker crashes.
      writePlugin(
        home,
        'crashy',
        {
          id: 'crashy',
          name: 'Crashy',
          version: '0.0.1',
          engine: '^0.1.0',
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

  it('runs a plugin command through the palette with lazy activation', async () => {
    await runFromPalette(d, 'say hello');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('Hello from a plugin')), {
      message: 'hello notification did not appear',
    });
  });

  it('switches theme and persists it to settings.json', async () => {
    await runFromPalette(d, 'color theme');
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

  it('opens settings, and the palette lists core, UI and plugin commands', async () => {
    await runFromPalette(d, 'open settings');
    await d.waitFor('.settings-panel');
    await (await d.$('.tb-search')).click();
    const input = await d.waitFor('.palette-input');
    const labels = await Promise.all((await d.$$('.palette-item')).map((e) => e.text()));
    await input.type(Keys.Escape);
    const text = labels.join('\n');
    assert.match(text, /Rescan Plugins/); // core (Rust)
    assert.match(text, /Toggle Panel/); // UI
    assert.match(text, /Say Hello/); // plugin (declared in its manifest)
  });

  it('reports an invalid plugin manifest without breaking startup', async () => {
    await runFromPalette(d, 'show plugins');
    const problem = await d.waitFor('.plugin-problem');
    assert.match(await problem.text(), /broken[\s\S]*not semver/);
  });

  it('isolates a crashing plugin and the shell stays responsive', async () => {
    await runFromPalette(d, 'crash the worker');
    await waitUntil(async () => (await toastTexts(d)).some((t) => /Crashy.*crashed/.test(t)), {
      message: 'crash notification did not appear',
    });
    await runFromPalette(d, 'say hello');
    await waitUntil(async () => (await toastTexts(d)).some((t) => t.includes('Hello from a plugin')), {
      message: 'shell did not respond after the crash',
    });
  });
});
