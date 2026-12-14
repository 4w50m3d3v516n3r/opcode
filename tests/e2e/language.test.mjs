// The German interface: at start, switched while running, and back.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Keys, launch, pressAlt, runFromMenu, waitUntil, writeSettings } from './harness.mjs';

const menuBar = (d) => d.execute(() => [...document.querySelectorAll('.menubar-item')].map((b) => b.textContent));
const tabs = (d) => d.execute(() => [...document.querySelectorAll('[data-tab]')].map((t) => t.textContent));
// biome-ignore lint/performance/useDomNodeTextContent: only what is visible
const visible = (d) => d.execute(() => document.body.innerText);

describe('German interface', () => {
  let app;
  let d;

  before(async () => {
    app = await launch((home) => writeSettings(home, { 'ui.language': 'de' }));
    d = app.driver;
  });
  after(async () => {
    await app?.close();
  });

  it('starts in German', async () => {
    await d.waitFor('.welcome');
    assert.deepEqual(await menuBar(d), [
      'Datei',
      'Bearbeiten',
      'Ansicht',
      'Projekt',
      'Erstellen',
      'Debuggen',
      'Extras',
      'Fenster',
      'Hilfe',
    ]);
    assert.ok((await tabs(d)).includes('Ausgabe'), (await tabs(d)).join());
    assert.equal(await d.execute(() => document.documentElement.lang), 'de');
    // Alt+D opens Datei, as the underlined letters say.
    await pressAlt(d, 'd');
    await d.waitFor('.menu-popup [data-command="file.save"]', { timeout: 3000 });
    assert.match(await visible(d), /Alles speichern/);
    await d.typeKeys(Keys.Escape);
    await d.typeKeys(Keys.Escape);
    await runFromMenu(d, 'tools', 'Optionen…');
    await d.waitFor('#setting-ui\\.language');
    assert.match(await visible(d), /Sprache der Oberfläche\./);
  });

  it('switches to English and back without a restart', async () => {
    const choose = (value) =>
      d.execute((v) => {
        const select = document.querySelector('#setting-ui\\.language');
        select.value = v;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
    await choose('en');
    await waitUntil(async () => (await menuBar(d))[0] === 'File', { message: 'the menus stayed German' });
    assert.ok((await tabs(d)).includes('Output'));
    assert.equal(JSON.parse(readFileSync(join(app.home, 'settings.json'), 'utf8'))['ui.language'], 'en');
    await choose('de');
    await waitUntil(async () => (await menuBar(d))[0] === 'Datei', { message: 'the menus stayed English' });
    assert.ok((await tabs(d)).includes('Ausgabe'));
  });
});
