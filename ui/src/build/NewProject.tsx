/** New Project: template gallery, parameters, location, missing packages. */

import { createMemo, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { tr, trx } from '../i18n/i18n.ts';
import { type CatalogEntry, packagesApi } from '../packages/api.ts';
import { addPackages } from '../packages/packages.ts';
import { toolchainApi } from '../toolchains/api.ts';
import { setup } from '../toolchains/setup.ts';
import { Icon } from '../ui/Icon.tsx';
import { layoutActions } from '../workbench/layoutStore.ts';
import { openFile, openFolder } from '../workspace/workspace.ts';
import { buildApi, type TemplateDef } from './api.ts';
import { refreshInfo } from './build.ts';

const LOCATION_KEY = 'opcode.newProject.location';

/** Essentials suggested for a template (spec section 8: "suggestions by project type"). */
function suggestedTags(templateId: string): string[] {
  if (/gui|direct3d|sdl|imgui/.test(templateId)) return ['gui'];
  if (/asio|echo|net/.test(templateId)) return ['network'];
  if (/lib|dll|com-server/.test(templateId)) return ['library', 'tests'];
  return ['console', 'tests'];
}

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
  const [catalog] = createResource(() => packagesApi.catalog().catch(() => null));
  const [essentials, setEssentials] = createSignal<string[]>([]);
  const [showAllEssentials, setShowAllEssentials] = createSignal(false);
  const essentialList = createMemo<CatalogEntry[]>(() => {
    const t = selected();
    const all = (catalog()?.entries ?? []).filter((c) => c.source);
    if (!t || showAllEssentials()) return all;
    const tags = suggestedTags(t.id);
    return all.filter((c) => c.tags.some((x) => tags.includes(x)) || essentials().includes(c.id));
  });
  const toggleEssential = (id: string, on: boolean) =>
    setEssentials((cur) => (on ? [...cur.filter((x) => x !== id), id] : cur.filter((x) => x !== id)));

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
    if (!n) return tr('Enter a project name.');
    if (!/^[A-Za-z]/.test(n)) return tr('The name must start with a letter.');
    if (!/^[A-Za-z0-9_-]+$/.test(n)) return tr("Use letters, digits, '-' and '_' only.");
    return null;
  };

  const browse = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const picked = await open({ directory: true, multiple: false, defaultPath: location() || undefined });
    if (typeof picked === 'string') setLocation(picked);
  };

  const install = async (t: TemplateDef, pkgs: string[]) => {
    setBusy(tr('Installing {0}…', pkgs.join(', ')));
    const r = await toolchainApi.install({
      components: [],
      packages: pkgs,
      arch: [arch()],
      msys2Root: setup.status?.config?.environment.root,
    });
    if (!r.ok) {
      const logFile = (r.done as { log?: string } | null)?.log;
      throw new Error(
        logFile ? tr('Package installation failed; see {0}.', logFile) : tr('Package installation failed.'),
      );
    }
    const again = await buildApi.missingPackages(t.id, { ...values });
    setMissing(again.missing);
    if (again.missing.length) throw new Error(tr('Still missing: {0}', again.missing.join(', ')));
  };

  const create = async (installFirst = false) => {
    const t = selected();
    if (!t) return;
    setError(null);
    if (nameError()) return setError(nameError());
    if (!location()) return setError(tr('Choose a location.'));
    try {
      setBusy(tr('Checking packages…'));
      const pk = await buildApi.missingPackages(t.id, { ...values });
      if (pk.missing.length) {
        if (!installFirst) {
          setMissing(pk.missing);
          setBusy(null);
          return;
        }
        await install(t, pk.missing);
      }
      setBusy(tr('Creating…'));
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
      notify({
        message: tr('Created {0}', name()),
        detail: tr('Build with Ctrl+Shift+B, run with Ctrl+F5.'),
        severity: 'info',
      });
      const libs = t.category === 'C/C++' ? essentials() : [];
      if (libs.length) {
        const titles = libs.map((id) => catalog()?.entries.find((c) => c.id === id)?.title ?? id);
        // Opt-in essentials: installed, then wired into CMakeLists.txt after the diff review.
        await addPackages(
          created.root,
          libs.map((id) => ({ source: 'catalog' as const, catalogId: id })),
          { title: titles.join(', ') },
        ).catch(() => {});
      }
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
            <h1>{tr('New Project')}</h1>
            <p class="muted">
              {tr(
                'Every template is a CMake project with presets for x64/x86, run profiles and a README. It builds in any CMake tool too.',
              )}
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
                {tr(c)}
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
                <span class="np-name">{tr(t.name)}</span>
                <span class="np-desc">{tr(t.description)}</span>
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
                <span>{tr('Project name')}</span>
                <input
                  class="input"
                  value={name()}
                  onInput={(e) => setName(e.currentTarget.value)}
                  spellcheck={false}
                  data-field="name"
                />
              </label>
              <label class="field">
                <span>{tr('Location (the project goes into a new folder here)')}</span>
                <div class="row-gap">
                  <input
                    class="input"
                    value={location()}
                    onInput={(e) => setLocation(e.currentTarget.value)}
                    spellcheck={false}
                    data-field="location"
                  />
                  <button type="button" class="btn-ghost" onClick={() => void browse()}>
                    <Icon name="folder" size={13} /> {tr('Browse…')}
                  </button>
                </div>
              </label>
              <For each={t().parameters}>
                {(p) => (
                  <Show
                    when={p.type === 'boolean'}
                    fallback={
                      <label class="field">
                        <span>{tr(p.label)}</span>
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
                      {tr(p.label)}
                    </label>
                  </Show>
                )}
              </For>
              <Show when={t().category === 'C/C++' && essentialList().length}>
                <div class="field" data-essentials>
                  <span>
                    {tr('Libraries (optional)')} —{' '}
                    {showAllEssentials() ? tr('all essentials') : tr('suggested for this kind of project')}{' '}
                    <button type="button" class="link-btn muted" onClick={() => setShowAllEssentials((v) => !v)}>
                      {showAllEssentials() ? tr('show suggestions') : tr('show all')}
                    </button>
                  </span>
                  <div class="np-essentials">
                    <For each={essentialList()}>
                      {(c) => (
                        <label class="check" data-essential={c.id}>
                          <input
                            type="checkbox"
                            checked={essentials().includes(c.id)}
                            onChange={(e) => toggleEssential(c.id, e.currentTarget.checked)}
                          />
                          <span>
                            {c.title}
                            {c.heavy ? ` ${tr('(large)')}` : ''}
                            <small>
                              {c.source === 'msys2' ? 'MSYS2' : 'vcpkg'} · {c.license}
                            </small>
                          </span>
                        </label>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
              <Show when={!t().architectures.includes(arch())}>
                <p class="muted small">
                  {tr(
                    'This template builds for {0}; the architecture switches when it is created.',
                    t().architectures.join(', '),
                  )}
                </p>
              </Show>
              <Show when={missing().length}>
                <div class="setup-result broken" data-missing={missing().join(' ')}>
                  <Icon name="warning" size={16} />
                  <span>
                    {trx(
                      'This template needs MSYS2 packages that are not installed: {0}',
                      <code>{missing().join(', ')}</code>,
                    )}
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
                      {tr('Create')}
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
                    {tr('Install packages and create')}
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
