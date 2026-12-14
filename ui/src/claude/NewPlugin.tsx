/** "New Plugin with Claude" (spec section 10): the prompt dialog. */

import { createSignal, For, type JSX, Show } from 'solid-js';
import { mark, tr } from '../i18n/i18n.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { startPluginSession } from './flows.ts';

const EXAMPLES = [
  mark("Show a live x64 calling-convention cheat-sheet panel that highlights the current function's register usage"),
  mark('Add a 6502 assembler language mode with ca65/ACME syntax highlighting and a build task that runs cc65'),
  mark('A panel that shows the PE imports of the current build output'),
];

const KINDS = [
  mark('panel'),
  mark('command'),
  mark('language'),
  mark('toolchain'),
  mark('template'),
  mark('status bar item'),
  mark('hover/completion'),
];

export function suggestName(text: string): string {
  const stop = new Set(['a', 'an', 'the', 'that', 'with', 'and', 'of', 'for', 'to', 'show', 'add', 'live', 'current']);
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !stop.has(w))
    .slice(0, 3);
  const n = words.join('-').replace(/^-+|-+$/g, '');
  return /^[a-z0-9]/.test(n) && n.length >= 2 ? n.slice(0, 40) : 'my-plugin';
}

export function NewPlugin(): JSX.Element {
  const [prompt, setPrompt] = createSignal('');
  const [name, setName] = createSignal('');
  const [nameEdited, setNameEdited] = createSignal(false);
  const [kinds, setKinds] = createSignal<string[]>([]);
  const [autoLoad, setAutoLoad] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const effectiveName = () => (nameEdited() ? name() : suggestName(prompt()));
  const start = async () => {
    setError(null);
    if (!prompt().trim()) return setError(tr('Describe the plugin you want.'));
    setBusy(true);
    try {
      await startPluginSession({
        request: prompt().trim(),
        name: effectiveName(),
        kinds: kinds(),
        autoLoad: autoLoad(),
      });
      layoutActions.close('new-plugin');
      setPrompt('');
      setNameEdited(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="setup panel-scroll new-plugin">
      <div class="setup-inner">
        <header class="setup-header">
          <div>
            <h1>{tr('New Plugin with Claude')}</h1>
            <p class="muted">
              {tr(
                'Claude Code builds the plugin in its own workspace, loads it into Opcode and fixes it until it runs cleanly. You watch the progress, try the plugin, then keep, revise or discard it.',
              )}
            </p>
          </div>
        </header>
        <section class="setup-card">
          <label class="field">
            <span>{tr('What should the plugin do?')}</span>
            <textarea
              class="input"
              rows={4}
              value={prompt()}
              onInput={(e) => setPrompt(e.currentTarget.value)}
              data-field="plugin-prompt"
            />
          </label>
          <div class="np-examples">
            <span class="muted small">{tr('Examples:')}</span>
            <For each={EXAMPLES}>
              {(ex) => (
                <button type="button" class="link-btn small" onClick={() => setPrompt(tr(ex))}>
                  {tr(ex)}
                </button>
              )}
            </For>
          </div>
          <label class="field">
            <span>{tr('Plugin id (folder name)')}</span>
            <input
              class="input"
              value={effectiveName()}
              spellcheck={false}
              onInput={(e) => {
                setNameEdited(true);
                setName(e.currentTarget.value);
              }}
              data-field="plugin-name"
            />
          </label>
          <div class="field">
            <span>{tr('Contribution types (optional)')}</span>
            <div class="np-essentials">
              <For each={KINDS}>
                {(k) => (
                  <label class="check">
                    <input
                      type="checkbox"
                      checked={kinds().includes(k)}
                      onChange={(e) =>
                        setKinds((c) => (e.currentTarget.checked ? [...c, k] : c.filter((x) => x !== k)))
                      }
                    />
                    {tr(k)}
                  </label>
                )}
              </For>
            </div>
          </div>
          <label class="check">
            <input type="checkbox" checked={autoLoad()} onChange={(e) => setAutoLoad(e.currentTarget.checked)} />
            {tr('Let Claude load, reload and test this plugin without asking each time (this session only)')}
          </label>
          <p class="muted small">
            {tr("The plugin's permissions (files, programs, network…) still need your approval before it first runs.")}
          </p>
          <Show when={error()}>
            <p class="probe-hint error" data-error>
              {error()}
            </p>
          </Show>
          <div class="row-gap np-actions">
            <span class="bl-spacer" />
            <button
              type="button"
              class="btn-primary"
              disabled={busy()}
              onClick={() => void start()}
              data-action="start-plugin"
            >
              {busy() ? tr('Starting…') : tr('Build it with Claude')}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
