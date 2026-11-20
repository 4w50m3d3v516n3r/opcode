import { For, type JSX, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { type PluginStatus, pluginViews } from '../plugins/host.ts';
import { Icon } from '../ui/Icon.tsx';
import { pluginProblems, plugins } from '../workbench/state.ts';

const LABEL: Record<PluginStatus, string> = {
  static: 'contributions only',
  inactive: 'not activated',
  activating: 'activating…',
  active: 'active',
  failed: 'failed',
  crashed: 'crashed',
  blocked: 'blocked',
};

export function PluginsPanel(): JSX.Element {
  return (
    <div class="panel-scroll plugins-panel">
      <div class="panel-toolbar">
        <span class="panel-caption">Installed</span>
        <button
          type="button"
          class="icon-btn"
          title="Rescan plugins"
          aria-label="Rescan plugins"
          onClick={() => run('plugins.rescan')}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <ul class="plugin-list">
        <For each={plugins()}>
          {(p) => {
            const v = () => pluginViews[p.manifest.id];
            return (
              <li class="plugin-card">
                <div class="plugin-head">
                  <span class="plugin-name">{p.manifest.name}</span>
                  <span class="plugin-version">{p.manifest.version}</span>
                  <Show when={p.bundled}>
                    <span class="pill">bundled</span>
                  </Show>
                  <span class={`status status-${v()?.status}`}>
                    {LABEL[v()?.status ?? 'inactive']}
                    <Show when={v()?.status === 'active' && v()?.activationMs !== undefined}>
                      {` · ${v()?.activationMs?.toFixed(0)} ms`}
                    </Show>
                  </span>
                </div>
                <Show when={p.manifest.description}>
                  <p class="plugin-desc">{p.manifest.description}</p>
                </Show>
                <Show when={v()?.error}>
                  <p class="plugin-error">{v()?.error}</p>
                </Show>
                <div class="plugin-meta">
                  <code>{p.manifest.id}</code>
                  <Show when={p.manifest.contributes.commands.length}>
                    <span>{p.manifest.contributes.commands.length} commands</span>
                  </Show>
                  <Show when={p.manifest.contributes.themes.length}>
                    <span>{p.manifest.contributes.themes.length} themes</span>
                  </Show>
                </div>
                <Show when={p.manifest.main}>
                  <div class="plugin-actions">
                    <button
                      type="button"
                      class="btn-ghost"
                      onClick={() => run('plugins.reload', { plugin: p.manifest.id })}
                    >
                      <Icon name="refresh" size={13} /> {v()?.status === 'active' ? 'Reload' : 'Activate'}
                    </button>
                    <button
                      type="button"
                      class="btn-ghost"
                      onClick={() => run('plugins.showLog', { plugin: p.manifest.id })}
                    >
                      <Icon name="output" size={13} /> Log
                    </button>
                  </div>
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
      <Show when={pluginProblems().length}>
        <div class="panel-toolbar">
          <span class="panel-caption">Problems</span>
        </div>
        <ul class="plugin-list">
          <For each={pluginProblems()}>
            {(pr) => (
              <li class="plugin-card plugin-problem">
                <div class="plugin-head">
                  <Icon name="warning" size={14} />
                  <span class="plugin-name">{pr.plugin ?? 'unknown'}</span>
                </div>
                <p class="plugin-error">{pr.message}</p>
                <div class="plugin-meta">
                  <code>{pr.dir}</code>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
