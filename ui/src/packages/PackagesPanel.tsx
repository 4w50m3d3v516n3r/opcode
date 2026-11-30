/** Packages: one search over MSYS2, vcpkg and the essentials (C/C++), and the
 *  assembly package registry with "Search GitHub" (spec section 8). */
import { createEffect, createResource, createSignal, For, type JSX, on, Show } from 'solid-js';
import { build } from '../build/build.ts';
import { notify } from '../core/notifications.ts';
import { Icon } from '../ui/Icon.tsx';
import { layoutActions } from '../workbench/layoutStore.ts';
import { type AsmEntry, type GithubRepo, type Info, packagesApi, type Row, type Source } from './api.ts';
import { addPackages, pkg, restore, setBusy, setupVcpkg } from './packages.ts';

function projectRoot(): string | null {
  const p = build.info?.project;
  return p && p.kind === 'cmake' ? p.root : null;
}

function NoProject(): JSX.Element {
  return <p class="muted small pkg-hint">Open a CMake project to add packages to it.</p>;
}

function CppTab(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [source, setSource] = createSignal<'all' | Source>('all');
  const [open, setOpen] = createSignal<string | null>(null);
  const [info, setInfo] = createSignal<Info | null>(null);
  const [catalog, { refetch: refetchCatalog }] = createResource(() => packagesApi.catalog());
  const [result] = createResource(
    () => ({ q: query().trim(), s: source(), g: pkg.generation }),
    ({ q, s }) => (q ? packagesApi.search(q, s) : Promise.resolve(null)),
  );
  createEffect(
    on(
      () => pkg.generation,
      () => void refetchCatalog(),
      { defer: true },
    ),
  );
  let timer: number | undefined;
  const onInput = (v: string) => {
    clearTimeout(timer);
    timer = window.setTimeout(() => setQuery(v), 250);
  };
  const key = (r: { source: string; package: string }) => `${r.source}:${r.package}`;
  const toggle = async (r: Row) => {
    if (open() === key(r)) return setOpen(null);
    setOpen(key(r));
    setInfo(null);
    try {
      setInfo(await packagesApi.info(r.source, r.package));
    } catch (e) {
      notify({ message: `No details for ${r.name}`, detail: String(e), severity: 'warning' });
    }
  };
  const add = (r: Row) => {
    const root = projectRoot();
    if (!root) return;
    void addPackages(root, [{ source: r.source, package: r.package, catalogId: r.catalogId }], {
      title: r.name,
    }).catch(() => {});
  };
  const addCatalog = (id: string, title: string) => {
    const root = projectRoot();
    if (!root) return;
    void addPackages(root, [{ source: 'catalog', catalogId: id }], { title }).catch(() => {});
  };
  return (
    <>
      <div class="pkg-search">
        <input
          class="input"
          placeholder="Search MSYS2 and vcpkg (e.g. json, boost, sqlite)"
          spellcheck={false}
          onInput={(e) => onInput(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && setQuery(e.currentTarget.value)}
          data-field="pkg-query"
        />
        <select
          class="select"
          value={source()}
          onChange={(e) => setSource(e.currentTarget.value as 'all' | Source)}
          aria-label="Source"
        >
          <option value="all">All</option>
          <option value="msys2">MSYS2</option>
          <option value="vcpkg">vcpkg</option>
        </select>
      </div>
      <Show when={!projectRoot()}>
        <NoProject />
      </Show>
      <Show when={result()?.warnings.length}>
        <For each={result()?.warnings}>{(w) => <p class="muted small pkg-hint">{w}</p>}</For>
      </Show>
      <Show when={(result() && !result()?.vcpkg.installed) || (catalog() && !catalog()?.vcpkg)}>
        <div class="pkg-hint row-gap">
          <span class="muted small">vcpkg is not installed (needed for ports MSYS2 lacks).</span>
          <button type="button" class="btn-ghost" disabled={!!pkg.busy} onClick={() => void setupVcpkg()}>
            Install vcpkg
          </button>
        </div>
      </Show>
      <Show
        when={query().trim()}
        fallback={
          <>
            <div class="panel-toolbar">
              <span class="panel-caption">Essentials</span>
            </div>
            <ul class="plugin-list">
              <For each={catalog()?.entries ?? []}>
                {(c) => (
                  <li class="plugin-card pkg-row" data-catalog={c.id}>
                    <div class="plugin-head">
                      <span class="plugin-name">{c.title}</span>
                      <span class="pill">{c.source || 'unavailable'}</span>
                      <Show when={c.heavy}>
                        <span class="pill warn">large</span>
                      </Show>
                      <span class="bl-spacer" />
                      <button
                        type="button"
                        class="btn-ghost"
                        disabled={!projectRoot() || !c.source || !!pkg.busy}
                        onClick={() => addCatalog(c.id, c.title)}
                        data-action="add"
                      >
                        Add
                      </button>
                    </div>
                    <p class="plugin-desc">{c.description}</p>
                    <div class="plugin-meta">
                      <code>{c.msys2Package ?? c.vcpkg}</code>
                      <span>{c.license}</span>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </>
        }
      >
        <Show when={result.loading}>
          <p class="muted small pkg-hint">
            <span class="spinner" /> Searching…
          </p>
        </Show>
        <ul class="plugin-list">
          <For each={result()?.rows ?? []}>
            {(r) => (
              <li class="plugin-card pkg-row" data-package={r.package} data-source={r.source}>
                <div class="plugin-head">
                  <button type="button" class="link-btn plugin-name" onClick={() => void toggle(r)}>
                    {r.name}
                  </button>
                  <span class="plugin-version">{r.version}</span>
                  <span class="pill">{r.source === 'msys2' ? 'MSYS2' : 'vcpkg'}</span>
                  <Show when={r.installed}>
                    <span class="pill ok">installed</span>
                  </Show>
                  <Show when={r.catalogId}>
                    <span class="pill">essential</span>
                  </Show>
                  <span class="bl-spacer" />
                  <button
                    type="button"
                    class="btn-ghost"
                    disabled={!projectRoot() || !!pkg.busy}
                    onClick={() => add(r)}
                    data-action="add"
                  >
                    Add
                  </button>
                </div>
                <p class="plugin-desc">{r.description}</p>
                <Show when={open() === key(r)}>
                  <Show when={info()} fallback={<span class="spinner" />}>
                    {(i) => (
                      <dl class="pkg-info">
                        <dt>License</dt>
                        <dd>{i().license || 'unknown'}</dd>
                        <dt>Size</dt>
                        <dd>
                          {i().installSize}
                          {i().downloadSize ? ` (download ${i().downloadSize})` : ''}
                        </dd>
                        <dt>Depends on</dt>
                        <dd>{i().dependencies.join(', ') || 'nothing'}</dd>
                        <Show when={i().homepage}>
                          <dt>Homepage</dt>
                          <dd>
                            <code>{i().homepage}</code>
                          </dd>
                        </Show>
                      </dl>
                    )}
                  </Show>
                </Show>
              </li>
            )}
          </For>
        </ul>
        <Show when={result() && !result()?.rows.length}>
          <p class="muted small pkg-hint">No packages match.</p>
        </Show>
      </Show>
    </>
  );
}

function AsmTab(): JSX.Element {
  const [query, setQuery] = createSignal('');
  const [assembler, setAssembler] = createSignal('');
  const [github, setGithub] = createSignal<GithubRepo[] | null>(null);
  const [rows] = createResource(
    () => ({ q: query(), a: assembler(), g: pkg.generation }),
    ({ q, a }) => packagesApi.asmSearch(q, a || undefined),
  );
  const add = async (e: AsmEntry) => {
    const root = projectRoot();
    if (!root) return;
    try {
      if (!e.installed) {
        setBusy(`Downloading ${e.name} ${e.version} (SHA-256 checked)…`);
        await packagesApi.asmInstall(e.name, e.version);
      }
      await addPackages(root, [{ source: 'asm', package: e.name, version: e.version }], { title: e.name });
    } catch (err) {
      notify({ message: `Could not add ${e.name}`, detail: String(err), severity: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const searchGithub = async () => {
    const q = query().trim() || 'win64 macros';
    setBusy(`Searching GitHub for “${q}”…`);
    try {
      setGithub(await packagesApi.githubSearch(q));
    } catch (e) {
      notify({ message: 'GitHub search failed', detail: String(e), severity: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const installGithub = async (r: GithubRepo) => {
    const root = projectRoot();
    if (!root) return;
    try {
      setBusy(`Downloading ${r.fullName} (unvetted)…`);
      const e = await packagesApi.githubInstall(r.fullName);
      await addPackages(root, [{ source: 'asm', package: e.name, version: e.version }], { title: r.fullName });
    } catch (err) {
      notify({ message: `Could not add ${r.fullName}`, detail: String(err), severity: 'error' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div class="pkg-search">
        <input
          class="input"
          placeholder="Search the asm registry (macros, win32, seh)"
          spellcheck={false}
          onInput={(e) => setQuery(e.currentTarget.value)}
          data-field="asm-query"
        />
        <select
          class="select"
          value={assembler()}
          onChange={(e) => setAssembler(e.currentTarget.value)}
          aria-label="Assembler"
        >
          <option value="">All</option>
          <option value="nasm">NASM</option>
          <option value="gas">GAS</option>
        </select>
      </div>
      <Show when={!projectRoot()}>
        <NoProject />
      </Show>
      <ul class="plugin-list">
        <For each={rows()?.rows ?? []}>
          {(e) => (
            <li class="plugin-card pkg-row" data-asm={e.name}>
              <div class="plugin-head">
                <span class="plugin-name">{e.name}</span>
                <span class="plugin-version">{e.version}</span>
                <span class="pill">{e.assembler.toUpperCase()}</span>
                <Show
                  when={!e.unvetted}
                  fallback={
                    <span class="pill warn" title="From GitHub: nobody checked that it assembles and links">
                      unvetted
                    </span>
                  }
                >
                  <Show when={e.verified}>
                    <span class="pill ok" title={`${e.verified?.assembler}; ${e.verified?.linker}`}>
                      verified
                    </span>
                  </Show>
                </Show>
                <Show when={e.installed}>
                  <span class="pill ok">installed</span>
                </Show>
                <span class="bl-spacer" />
                <button
                  type="button"
                  class="btn-ghost"
                  disabled={!projectRoot() || !!pkg.busy}
                  onClick={() => void add(e)}
                  data-action="add"
                >
                  Add
                </button>
              </div>
              <p class="plugin-desc">{e.description}</p>
              <div class="plugin-meta">
                <span>{e.license}</span>
                <span>{e.arch.join(', ')}</span>
                <Show when={e.homepage}>
                  <code>{e.homepage}</code>
                </Show>
              </div>
              <Show when={e.usage}>
                <p class="muted small">{e.usage}</p>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <div class="panel-toolbar">
        <span class="panel-caption">GitHub</span>
        <button
          type="button"
          class="btn-ghost"
          disabled={!!pkg.busy}
          onClick={() => void searchGithub()}
          data-action="github"
        >
          Search GitHub
        </button>
      </div>
      <Show when={github()}>
        <p class="muted small pkg-hint">
          Unvetted: these repositories are not in a registry. Check the license and the code before you use them.
        </p>
        <ul class="plugin-list">
          <For each={github() ?? []}>
            {(r) => (
              <li class="plugin-card pkg-row" data-github={r.fullName}>
                <div class="plugin-head">
                  <span class="plugin-name">{r.fullName}</span>
                  <span class="plugin-version">★ {r.stars}</span>
                  <span class="pill warn">unvetted</span>
                  <span class="bl-spacer" />
                  <button
                    type="button"
                    class="btn-ghost"
                    disabled={!projectRoot() || !!pkg.busy || !r.license}
                    title={r.license ? '' : 'No license: you may not use this code'}
                    onClick={() => void installGithub(r)}
                  >
                    Add
                  </button>
                </div>
                <p class="plugin-desc">{r.description}</p>
                <div class="plugin-meta">
                  <span>{r.license ?? 'no license'}</span>
                  <span>{r.language}</span>
                  <span>updated {r.pushedAt}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}

export function PackagesPanel(): JSX.Element {
  const [tab, setTab] = createSignal<'cpp' | 'asm'>('cpp');
  return (
    <div class="panel-scroll packages-panel">
      <div class="panel-toolbar">
        <div class="bl-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab() === 'cpp'}
            classList={{ active: tab() === 'cpp' }}
            onClick={() => setTab('cpp')}
          >
            C/C++
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab() === 'asm'}
            classList={{ active: tab() === 'asm' }}
            onClick={() => setTab('asm')}
            data-tab="asm"
          >
            Assembly
          </button>
        </div>
        <span class="bl-spacer" />
        <button
          type="button"
          class="icon-btn"
          title="Include Paths & Libraries"
          aria-label="Include Paths & Libraries"
          onClick={() => layoutActions.reveal('include-paths')}
        >
          <Icon name="folder" size={14} />
        </button>
        <button
          type="button"
          class="icon-btn"
          title="Restore the project's packages"
          aria-label="Restore packages"
          disabled={!projectRoot() || !!pkg.busy}
          onClick={() => {
            const r = projectRoot();
            if (r) void restore(r);
          }}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <Show when={pkg.busy}>
        <p class="muted small pkg-hint pkg-busy" data-busy>
          <span class="spinner" /> {pkg.busy}
        </p>
      </Show>
      <Show when={tab() === 'cpp'} fallback={<AsmTab />}>
        <CppTab />
      </Show>
    </div>
  );
}
