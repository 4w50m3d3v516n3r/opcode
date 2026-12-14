/** Include Paths & Libraries per target, with where each comes from
 *  (CMake, MSYS2, vcpkg, toolchain, asm package, manual). A manual add
 *  writes CMake (reviewed as a diff). */

import { createMemo, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { build, refreshInfo } from '../build/build.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { showInputBox } from '../workbench/palette.ts';
import { packagesApi } from './api.ts';
import { addPackages, pkg } from './packages.ts';

/** Where a path comes from (packages.rs); the rest are names: CMake, MSYS2, vcpkg. */
const ORIGINS = [mark('toolchain'), mark('asm package'), mark('manual')];
const originLabel = (origin: string) => (ORIGINS.includes(origin) ? tr(origin) : origin);

export function IncludePaths(): JSX.Element {
  const [target, setTarget] = createSignal<string | null>(null);
  const [data, { refetch }] = createResource(
    () => {
      const i = build.info;
      return i?.project && i.buildDir && i.configured
        ? { root: i.project.root, dir: i.buildDir, g: pkg.generation, last: build.last?.id }
        : null;
    },
    ({ root, dir }) => packagesApi.targetUsage(root, dir),
  );
  const current = createMemo(() => {
    const ts = data()?.targets ?? [];
    return ts.find((t) => t.name === target()) ?? ts[0];
  });
  const addManual = async (kind: 'include' | 'library') => {
    const root = build.info?.project?.root;
    const t = current();
    if (!root || !t) return;
    const value = await showInputBox({
      prompt:
        kind === 'include'
          ? tr('Include folder for {0} (absolute, or relative to the project)', t.name)
          : tr('Library for {0} (a .a/.lib file, or a name like ws2_32)', t.name),
      validate: (v) => (v.trim() ? null : tr('Enter a value.')),
    });
    if (!value) return;
    await addPackages(root, [{ source: 'manual', kind, package: value.trim() }], {
      target: t.name,
      title: value.trim(),
    }).catch(() => {});
  };
  return (
    <div class="setup panel-scroll include-paths">
      <div class="setup-inner">
        <header class="setup-header">
          <div>
            <h1>{tr('Include Paths & Libraries')}</h1>
            <p class="muted">{tr("What each target compiles and links with, from CMake's last configure.")}</p>
          </div>
        </header>
        <Show
          when={build.info?.configured}
          fallback={<p class="muted">{tr('Configure or build the project first (Ctrl+Shift+B).')}</p>}
        >
          <div class="row-gap">
            <select
              class="select"
              value={current()?.name ?? ''}
              onChange={(e) => setTarget(e.currentTarget.value)}
              aria-label={tr('Target')}
            >
              <For each={data()?.targets ?? []}>{(t) => <option value={t.name}>{t.name}</option>}</For>
            </select>
            <span class="bl-spacer" />
            <button type="button" class="btn-ghost" onClick={() => void addManual('include')} data-action="add-include">
              {tr('Add include folder…')}
            </button>
            <button type="button" class="btn-ghost" onClick={() => void addManual('library')} data-action="add-library">
              {tr('Add library…')}
            </button>
            <button
              type="button"
              class="btn-ghost"
              onClick={() => {
                void refreshInfo().then(() => refetch());
              }}
            >
              {tr('Refresh')}
            </button>
          </div>
          <Show when={data.error}>
            <p class="probe-hint error">{String(data.error)}</p>
          </Show>
          <Show when={current()}>
            {(t) => (
              <>
                <section class="setup-card">
                  <h2>{tr('Include paths')}</h2>
                  <table class="pe-table pkg-table" data-section="includes">
                    <tbody>
                      <For
                        each={t().includes}
                        fallback={
                          <tr>
                            <td class="muted">{tr("Only the compiler's default folders.")}</td>
                          </tr>
                        }
                      >
                        {(i) => (
                          <tr>
                            <td>
                              <code>{i.path}</code>
                            </td>
                            <td>
                              <span class="pill" data-origin={i.origin}>
                                {originLabel(i.origin)}
                              </span>
                              <Show when={i.system}>
                                <span class="pill">{tr('system')}</span>
                              </Show>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </section>
                <section class="setup-card">
                  <h2>{tr('Libraries')}</h2>
                  <table class="pe-table pkg-table" data-section="libraries">
                    <tbody>
                      <For
                        each={t().libraries}
                        fallback={
                          <tr>
                            <td class="muted">{tr('None besides the defaults.')}</td>
                          </tr>
                        }
                      >
                        {(l) => (
                          <tr>
                            <td>
                              <code>{l.item}</code>
                            </td>
                            <td>
                              <span class="pill" data-origin={l.origin}>
                                {originLabel(l.origin)}
                              </span>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </section>
                <Show when={t().defines.length}>
                  <section class="setup-card">
                    <h2>{tr('Definitions')}</h2>
                    <p>
                      <For each={t().defines}>{(d) => <code class="pkg-define">{d}</code>}</For>
                    </p>
                  </section>
                </Show>
              </>
            )}
          </Show>
        </Show>
      </div>
    </div>
  );
}
