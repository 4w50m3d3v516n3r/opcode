/** Packages: one search over MSYS2, vcpkg and the essentials (C/C++), and the
 *  assembly package registry with "Search GitHub" (spec section 8). */

import { createEffect, createResource, createSignal, For, type JSX, on, Show } from 'solid-js';
import { build } from '../build/build.ts';
import { notify } from '../core/notifications.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { layoutActions } from '../workbench/layoutStore.ts';
import { type AsmEntry, type GithubRepo, type Info, packagesApi, type Row, type Source } from './api.ts';
import { addPackages, pkg, restore, setBusy, setupVcpkg } from './packages.ts';

function projectRoot(): string | null {
  const p = build.info?.project;
  return p && p.kind === 'cmake' ? p.root : null;
}

function NoProject(): JSX.Element {
  return <p class="muted small pkg-hint">{tr('Open a CMake project to add packages to it.')}</p>;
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
      notify({ message: tr('No details for {0}', r.name), detail: String(e), severity: 'warning' });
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
          placeholder={tr('Search MSYS2 and vcpkg (e.g. json, boost, sqlite)')}
          spellcheck={false}
          onInput={(e) => onInput(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && setQuery(e.currentTarget.value)}
          data-field="pkg-query"
        />
        <select
          class="select"
          value={source()}
          onChange={(e) => setSource(e.currentTarget.value as 'all' | Source)}
          aria-label={tr('Source')}
        >
          <option value="all">{tr('All')}</option>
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
          <span class="muted small">{tr('vcpkg is not installed (needed for ports MSYS2 lacks).')}</span>
          <button type="button" class="btn-ghost" disabled={!!pkg.busy} onClick={() => void setupVcpkg()}>
            {tr('Install vcpkg')}
          </button>
        </div>
      </Show>
      <Show
        when={query().trim()}
        fallback={
          <>
            <div class="panel-toolbar">
              <span class="panel-caption">{tr('Essentials')}</span>
            </div>
            <ul class="plugin-list">
              <For each={catalog()?.entries ?? []}>
                {(c) => (
                  <li class="plugin-card pkg-row" data-catalog={c.id}>
                    <div class="plugin-head">
                      <span class="plugin-name">{c.title}</span>
                      <span class="pill">{c.source || tr('unavailable')}</span>
                      <Show when={c.heavy}>
                        <span class="pill warn">{tr('large')}</span>
                      </Show>
                      <span class="bl-spacer" />
                      <button
                        type="button"
                        class="btn-ghost"
                        disabled={!projectRoot() || !c.source || !!pkg.busy}
                        onClick={() => addCatalog(c.id, c.title)}
                        data-action="add"
                      >
                        {tr('Add')}
                      </button>
                    </div>
                    <p class="plugin-desc">{tr(c.description)}</p>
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
            <span class="spinner" /> {tr('Searching…')}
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
                    <span class="pill ok">{tr('installed')}</span>
                  </Show>
                  <Show when={r.catalogId}>
                    <span class="pill">{tr('essential')}</span>
                  </Show>
                  <span class="bl-spacer" />
                  <button
                    type="button"
                    class="btn-ghost"
                    disabled={!projectRoot() || !!pkg.busy}
                    onClick={() => add(r)}
                    data-action="add"
                  >
                    {tr('Add')}
                  </button>
                </div>
                <p class="plugin-desc">{r.description}</p>
                <Show when={open() === key(r)}>
                  <Show when={info()} fallback={<span class="spinner" />}>
                    {(i) => (
                      <dl class="pkg-info">
                        <dt>{tr('License')}</dt>
                        <dd>{i().license || tr('unknown')}</dd>
                        <dt>{tr('Size')}</dt>
                        <dd>
                          {i().installSize}
                          {i().downloadSize ? tr(' (download {0})', i().downloadSize) : ''}
                        </dd>
                        <dt>{tr('Depends on')}</dt>
                        <dd>{i().dependencies.join(', ') || tr('nothing')}</dd>
                        <Show when={i().homepage}>
                          <dt>{tr('Homepage')}</dt>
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
          <p class="muted small pkg-hint">{tr('No packages match.')}</p>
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
        setBusy(tr('Downloading {0} {1} (SHA-256 checked)…', e.name, e.version));
        await packagesApi.asmInstall(e.name, e.version);
      }
      await addPackages(root, [{ source: 'asm', package: e.name, version: e.version }], { title: e.name });
    } catch (err) {
      notify({ message: tr('Could not add {0}', e.name), detail: String(err), severity: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const searchGithub = async () => {
    const q = query().trim() || 'win64 macros';
    setBusy(tr('Searching GitHub for “{0}”…', q));
    try {
      setGithub(await packagesApi.githubSearch(q));
    } catch (e) {
      notify({ message: tr('GitHub search failed'), detail: String(e), severity: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const installGithub = async (r: GithubRepo) => {
    const root = projectRoot();
    if (!root) return;
    try {
      setBusy(tr('Downloading {0} (unvetted)…', r.fullName));
      const e = await packagesApi.githubInstall(r.fullName);
      await addPackages(root, [{ source: 'asm', package: e.name, version: e.version }], { title: r.fullName });
    } catch (err) {
      notify({ message: tr('Could not add {0}', r.fullName), detail: String(err), severity: 'error' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div class="pkg-search">
        <input
          class="input"
          placeholder={tr('Search the asm registry (macros, win32, seh)')}
          spellcheck={false}
          onInput={(e) => setQuery(e.currentTarget.value)}
          data-field="asm-query"
        />
        <select
          class="select"
          value={assembler()}
          onChange={(e) => setAssembler(e.currentTarget.value)}
          aria-label={tr('Assembler')}
        >
          <option value="">{tr('All')}</option>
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
                    <span class="pill warn" title={tr('From GitHub: nobody checked that it assembles and links')}>
                      {tr('unvetted')}
                    </span>
                  }
                >
                  <Show when={e.verified}>
                    <span class="pill ok" title={`${e.verified?.assembler}; ${e.verified?.linker}`}>
                      {tr('verified')}
                    </span>
                  </Show>
                </Show>
                <Show when={e.installed}>
                  <span class="pill ok">{tr('installed')}</span>
                </Show>
                <span class="bl-spacer" />
                <button
                  type="button"
                  class="btn-ghost"
                  disabled={!projectRoot() || !!pkg.busy}
                  onClick={() => void add(e)}
                  data-action="add"
                >
                  {tr('Add')}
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
          {tr('Search GitHub')}
        </button>
      </div>
      <Show when={github()}>
        <p class="muted small pkg-hint">
          {tr(
            'Unvetted: these repositories are not in a registry. Check the license and the code before you use them.',
          )}
        </p>
        <ul class="plugin-list">
          <For each={github() ?? []}>
            {(r) => (
              <li class="plugin-card pkg-row" data-github={r.fullName}>
                <div class="plugin-head">
                  <span class="plugin-name">{r.fullName}</span>
                  <span class="plugin-version">★ {r.stars}</span>
                  <span class="pill warn">{tr('unvetted')}</span>
                  <span class="bl-spacer" />
                  <button
                    type="button"
                    class="btn-ghost"
                    disabled={!projectRoot() || !!pkg.busy || !r.license}
                    title={r.license ? '' : tr('No license: you may not use this code')}
                    onClick={() => void installGithub(r)}
                  >
                    {tr('Add')}
                  </button>
                </div>
                <p class="plugin-desc">{r.description}</p>
                <div class="plugin-meta">
                  <span>{r.license ?? tr('no license')}</span>
                  <span>{r.language}</span>
                  <span>{tr('updated {0}', r.pushedAt)}</span>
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
            {tr('Assembly')}
          </button>
        </div>
        <span class="bl-spacer" />
        <button
          type="button"
          class="icon-btn"
          title={tr('Include Paths & Libraries')}
          aria-label={tr('Include Paths & Libraries')}
          onClick={() => layoutActions.reveal('include-paths')}
        >
          <Icon name="folder" size={14} />
        </button>
        <button
          type="button"
          class="icon-btn"
          title={tr("Restore the project's packages")}
          aria-label={tr('Restore packages')}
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
