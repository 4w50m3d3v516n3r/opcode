/** New Project: template gallery, parameters, location, missing packages. */
import { createMemo, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { toolchainApi } from '../toolchains/api.ts';
import { setup } from '../toolchains/setup.ts';
import { Icon } from '../ui/Icon.tsx';
import { layoutActions } from '../workbench/layoutStore.ts';
import { openFile, openFolder } from '../workspace/workspace.ts';
import { buildApi, type TemplateDef } from './api.ts';
import { refreshInfo } from './build.ts';

const LOCATION_KEY = 'opcode.newProject.location';

function defaultLocation(): string {
  try {
    const saved = localStorage.getItem(LOCATION_KEY);
    if (saved) return saved;
  } catch {}
  return '';
}

export function NewProject(): JSX.Element {
  const [templates] = createResource(() => buildApi.templates());
  const [category, setCategory] = createSignal<'C/C++' | 'Assembly'>('C/C++');
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [name, setName] = createSignal('');
  const [location, setLocation] = createSignal(defaultLocation());
  const [values, setValues] = createStore<Record<string, unknown>>({});
  const [busy, setBusy] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [missing, setMissing] = createSignal<string[]>([]);

  const list = createMemo(() => (templates() ?? []).filter((t) => t.category === category() && !t.optional));
  const selected = createMemo(() => (templates() ?? []).find((t) => t.id === selectedId()) ?? list()[0]);
  const arch = () => settings.get<string>('build.architecture');

  const select = (t: TemplateDef) => {
    setSelectedId(t.id);
    setMissing([]);
    setError(null);
    const v: Record<string, unknown> = {};
    for (const p of t.parameters) {
      v[p.id] = p.id === 'gasSyntax' ? (setup.status?.config?.preferences.gasSyntax ?? p.default) : p.default;
    }
    setValues(reconcile(v));
    if (!name()) setName(t.category === 'Assembly' ? 'asm-app' : 'app');
  };

  const nameError = () => {
    const n = name();
    if (!n) return 'Enter a project name.';
    if (!/^[A-Za-z]/.test(n)) return 'The name must start with a letter.';
    if (!/^[A-Za-z0-9_-]+$/.test(n)) return "Use letters, digits, '-' and '_' only.";
    return null;
  };

  const browse = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const picked = await open({ directory: true, multiple: false, defaultPath: location() || undefined });
    if (typeof picked === 'string') setLocation(picked);
  };

  const install = async (t: TemplateDef, pkgs: string[]) => {
    setBusy(`Installing ${pkgs.join(', ')}…`);
    const r = await toolchainApi.install({
      components: [],
      packages: pkgs,
      arch: [arch()],
      msys2Root: setup.status?.config?.environment.root,
    });
    if (!r.ok) {
      const logFile = (r.done as { log?: string } | null)?.log;
      throw new Error(`Package installation failed${logFile ? `; see ${logFile}` : ''}.`);
    }
    const again = await buildApi.missingPackages(t.id, { ...values });
    setMissing(again.missing);
    if (again.missing.length) throw new Error(`Still missing: ${again.missing.join(', ')}`);
  };

  const create = async (installFirst = false) => {
    const t = selected();
    if (!t) return;
    setError(null);
    if (nameError()) return setError(nameError());
    if (!location()) return setError('Choose a location.');
    try {
      setBusy('Checking packages…');
      const pk = await buildApi.missingPackages(t.id, { ...values });
      if (pk.missing.length) {
        if (!installFirst) {
          setMissing(pk.missing);
          setBusy(null);
          return;
        }
        await install(t, pk.missing);
      }
      setBusy('Creating…');
      const created = await buildApi.createProject(t.id, location(), name(), { ...values });
      try {
        localStorage.setItem(LOCATION_KEY, location());
      } catch {}
      if (t.architectures.length && !t.architectures.includes(arch()))
        await settings.set('build.architecture', t.architectures[0]);
      await openFolder(created.root);
      await refreshInfo();
      for (const f of created.open) await openFile(f);
      layoutActions.close?.('new-project');
      notify({ message: `Created ${name()}`, detail: 'Build with Ctrl+Shift+B, run with Ctrl+F5.', severity: 'info' });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="setup panel-scroll new-project">
      <div class="setup-inner">
        <header class="setup-header">
          <div>
            <h1>New Project</h1>
            <p class="muted">
              Every template is a CMake project with presets for x64/x86, run profiles and a README. It builds in any
              CMake tool too.
            </p>
          </div>
        </header>
        <div class="bl-tabs np-cats" role="tablist">
          <For each={['C/C++', 'Assembly'] as const}>
            {(c) => (
              <button
                type="button"
                role="tab"
                aria-selected={category() === c}
                classList={{ active: category() === c }}
                onClick={() => setCategory(c)}
              >
                {c}
              </button>
            )}
          </For>
        </div>
        <div class="np-grid">
          <For each={list()}>
            {(t) => (
              <button
                type="button"
                class="np-card"
                classList={{ selected: selected()?.id === t.id }}
                data-template={t.id}
                onClick={() => select(t)}
              >
                <span class="np-name">{t.name}</span>
                <span class="np-desc">{t.description}</span>
                <span class="np-archs">
                  <For each={t.architectures}>{(a) => <span class="pill">{a}</span>}</For>
                </span>
              </button>
            )}
          </For>
        </div>
        <Show when={selected()}>
          {(t) => (
            <section class="setup-card np-form">
              <h2>{t().name}</h2>
              <label class="field">
                <span>Project name</span>
                <input
                  class="input"
                  value={name()}
                  onInput={(e) => setName(e.currentTarget.value)}
                  spellcheck={false}
                  data-field="name"
                />
              </label>
              <label class="field">
                <span>Location (the project goes into a new folder here)</span>
                <div class="row-gap">
                  <input
                    class="input"
                    value={location()}
                    onInput={(e) => setLocation(e.currentTarget.value)}
                    spellcheck={false}
                    data-field="location"
                  />
                  <button type="button" class="btn-ghost" onClick={() => void browse()}>
                    <Icon name="folder" size={13} /> Browse…
                  </button>
                </div>
              </label>
              <For each={t().parameters}>
                {(p) => (
                  <Show
                    when={p.type === 'boolean'}
                    fallback={
                      <label class="field">
                        <span>{p.label}</span>
                        <Show
                          when={p.type === 'enum'}
                          fallback={
                            <input
                              class="input"
                              value={String(values[p.id] ?? '')}
                              onInput={(e) => setValues(p.id, e.currentTarget.value)}
                            />
                          }
                        >
                          <select
                            class="select"
                            value={String(values[p.id])}
                            onChange={(e) => setValues(p.id, e.currentTarget.value)}
                            data-param={p.id}
                          >
                            <For each={p.options}>{(o) => <option value={o.value}>{o.label}</option>}</For>
                          </select>
                        </Show>
                      </label>
                    }
                  >
                    <label class="check">
                      <input
                        type="checkbox"
                        checked={!!values[p.id]}
                        onChange={(e) => setValues(p.id, e.currentTarget.checked)}
                      />
                      {p.label}
                    </label>
                  </Show>
                )}
              </For>
              <Show when={!t().architectures.includes(arch())}>
                <p class="muted small">
                  This template builds for {t().architectures.join(' and ')}; the architecture switches when it is
                  created.
                </p>
              </Show>
              <Show when={missing().length}>
                <div class="setup-result broken" data-missing={missing().join(' ')}>
                  <Icon name="warning" size={16} />
                  <span>
                    This template needs MSYS2 packages that are not installed: <code>{missing().join(', ')}</code>
                  </span>
                </div>
              </Show>
              <Show when={error()}>
                <p class="probe-hint error" data-error>
                  {error()}
                </p>
              </Show>
              <div class="row-gap np-actions">
                <Show when={busy()}>
                  <span class="muted">
                    <span class="spinner" /> {busy()}
                  </span>
                </Show>
                <span class="bl-spacer" />
                <Show
                  when={missing().length}
                  fallback={
                    <button
                      type="button"
                      class="btn-primary"
                      disabled={!!busy()}
                      onClick={() => void create()}
                      data-action="create"
                    >
                      Create
                    </button>
                  }
                >
                  <button
                    type="button"
                    class="btn-primary"
                    disabled={!!busy()}
                    onClick={() => void create(true)}
                    data-action="install-create"
                  >
                    Install packages and create
                  </button>
                </Show>
              </div>
            </section>
          )}
        </Show>
      </div>
    </div>
  );
}
