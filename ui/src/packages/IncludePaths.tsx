/** Include Paths & Libraries per target, with where each comes from
 *  (CMake, MSYS2, vcpkg, toolchain, asm package, manual). A manual add
 *  writes CMake (reviewed as a diff). */
import { createMemo, createResource, createSignal, For, type JSX, Show } from 'solid-js';
import { build, refreshInfo } from '../build/build.ts';
import { showInputBox } from '../workbench/palette.ts';
import { packagesApi } from './api.ts';
import { addPackages, pkg } from './packages.ts';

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
          ? `Include folder for ${t.name} (absolute, or relative to the project)`
          : `Library for ${t.name} (a .a/.lib file, or a name like ws2_32)`,
      validate: (v) => (v.trim() ? null : 'Enter a value.'),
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
            <h1>Include Paths &amp; Libraries</h1>
            <p class="muted">What each target compiles and links with, from CMake's last configure.</p>
          </div>
        </header>
        <Show
          when={build.info?.configured}
          fallback={<p class="muted">Configure or build the project first (Ctrl+Shift+B).</p>}
        >
          <div class="row-gap">
            <select
              class="select"
              value={current()?.name ?? ''}
              onChange={(e) => setTarget(e.currentTarget.value)}
              aria-label="Target"
            >
              <For each={data()?.targets ?? []}>{(t) => <option value={t.name}>{t.name}</option>}</For>
            </select>
            <span class="bl-spacer" />
            <button type="button" class="btn-ghost" onClick={() => void addManual('include')} data-action="add-include">
              Add include folder…
            </button>
            <button type="button" class="btn-ghost" onClick={() => void addManual('library')} data-action="add-library">
              Add library…
            </button>
            <button
              type="button"
              class="btn-ghost"
              onClick={() => {
                void refreshInfo().then(() => refetch());
              }}
            >
              Refresh
            </button>
          </div>
          <Show when={data.error}>
            <p class="probe-hint error">{String(data.error)}</p>
          </Show>
          <Show when={current()}>
            {(t) => (
              <>
                <section class="setup-card">
                  <h2>Include paths</h2>
                  <table class="pe-table pkg-table" data-section="includes">
                    <tbody>
                      <For
                        each={t().includes}
                        fallback={
                          <tr>
                            <td class="muted">Only the compiler's default folders.</td>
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
                                {i.origin}
                              </span>
                              <Show when={i.system}>
                                <span class="pill">system</span>
                              </Show>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </section>
                <section class="setup-card">
                  <h2>Libraries</h2>
                  <table class="pe-table pkg-table" data-section="libraries">
                    <tbody>
                      <For
                        each={t().libraries}
                        fallback={
                          <tr>
                            <td class="muted">None besides the defaults.</td>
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
                                {l.origin}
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
                    <h2>Definitions</h2>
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
