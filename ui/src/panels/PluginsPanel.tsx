/** Plugin Manager (spec section 11): installed plugins with status,
 *  permissions, statistics, and the actions to manage them. */

import { For, type JSX, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import type { DiscoveredPlugin } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { mark, tr, trx } from '../i18n/i18n.ts';
import { disabledPlugins, type PluginStatus, pluginHost, pluginViews } from '../plugins/host.ts';
import { installFromFile, runTests, setDisabled, uninstall } from '../plugins/manager.ts';
import { Icon } from '../ui/Icon.tsx';
import { pluginProblems, plugins } from '../workbench/state.ts';

const LABEL: Record<PluginStatus, string> = {
  static: mark('contributions only'),
  inactive: mark('not activated'),
  activating: mark('activating…'),
  active: mark('active'),
  failed: mark('failed'),
  crashed: mark('crashed'),
  blocked: mark('blocked'),
  'needs-approval': mark('needs approval'),
  disabled: mark('disabled'),
};

const PERMISSION_TEXT: Record<string, string> = {
  'fs:project': mark('read and write files in the open folder'),
  'fs:any': mark('read and write any file'),
  'process:spawn': mark('run programs'),
  network: mark('make HTTPS requests'),
  debug: mark("read the debugger's state"),
  editor: mark('change text in the editor'),
};

const SOURCE: Record<string, string> = {
  bundled: mark('bundled'),
  user: mark('installed'),
  dev: mark('in development'),
};

function stats(id: string): string {
  const v = pluginViews[id];
  const parts: string[] = [];
  if (v?.activationMs !== undefined) parts.push(tr('activated in {0} ms', v.activationMs.toFixed(0)));
  if (v?.busyMs !== undefined) parts.push(tr('busy {0} ms in {1} calls', v.busyMs.toFixed(0), v.calls));
  if (v?.busyLastMinuteMs) parts.push(tr('{0} ms in the last minute', v.busyLastMinuteMs.toFixed(0)));
  return parts.join(' · ');
}

function Card(props: { p: DiscoveredPlugin }): JSX.Element {
  const id = () => props.p.manifest.id;
  const v = () => pluginViews[id()];
  const disabled = () => disabledPlugins().includes(id());
  const act = (f: () => Promise<unknown>) => () =>
    void f().catch((e) => notify({ message: String(e instanceof Error ? e.message : e), severity: 'error' }));
  return (
    <li class="plugin-card" data-plugin={id()} data-status={v()?.status}>
      <div class="plugin-head">
        <span class="plugin-name">{props.p.manifest.name}</span>
        <span class="plugin-version">{props.p.manifest.version}</span>
        <span class="pill">{tr(SOURCE[props.p.source] ?? props.p.source)}</span>
        <span class={`status status-${v()?.status}`}>{tr(LABEL[v()?.status ?? 'inactive'])}</span>
      </div>
      <Show when={props.p.manifest.description}>
        <p class="plugin-desc">{tr(props.p.manifest.description ?? '')}</p>
      </Show>
      <Show when={v()?.error && v()?.status !== 'needs-approval'}>
        <p class="plugin-error">{v()?.error}</p>
      </Show>
      <For each={props.p.warnings ?? []}>{(w) => <p class="plugin-warning">{w}</p>}</For>
      <Show when={v()?.status === 'needs-approval'}>
        <div class="plugin-approval" data-approval={id()}>
          <p>{trx('{0} asks to:', <strong>{props.p.manifest.name}</strong>)}</p>
          <ul>
            <For each={props.p.manifest.permissions}>
              {(perm) => (
                <li>
                  <code>{perm}</code> — {tr(PERMISSION_TEXT[perm] ?? perm)}
                </li>
              )}
            </For>
          </ul>
          <div class="plugin-actions">
            <button
              type="button"
              class="btn-primary"
              data-action="approve"
              onClick={act(async () => {
                await pluginHost.approve(id());
                await pluginHost.activate(id());
              })}
            >
              {tr('Approve and activate')}
            </button>
            <button type="button" class="btn-ghost" onClick={() => pluginHost.deny(id())}>
              {tr('Not now')}
            </button>
          </div>
        </div>
      </Show>
      <div class="plugin-meta">
        <code>{id()}</code>
        <Show when={props.p.manifest.permissions.length && v()?.status !== 'needs-approval'}>
          <span title={props.p.manifest.permissions.map((x) => tr(PERMISSION_TEXT[x] ?? x)).join(', ')}>
            {props.p.manifest.permissions.join(', ')}
          </span>
        </Show>
        <Show when={stats(id())}>
          <span data-stats>{stats(id())}</span>
        </Show>
      </div>
      <div class="plugin-actions">
        <Show when={props.p.manifest.main && !disabled() && v()?.status !== 'needs-approval'}>
          <button type="button" class="btn-ghost" onClick={() => run('plugins.reload', { plugin: id() })}>
            <Icon name="refresh" size={13} /> {v()?.status === 'active' ? tr('Reload') : tr('Activate')}
          </button>
          <button type="button" class="btn-ghost" data-action="tests" onClick={act(() => runTests(id()))}>
            {tr('Tests')}
          </button>
        </Show>
        <button type="button" class="btn-ghost" onClick={() => run('plugins.showLog', { plugin: id() })}>
          <Icon name="output" size={13} /> {tr('Log')}
        </button>
        <button type="button" class="btn-ghost" onClick={act(() => setDisabled(id(), !disabled()))}>
          {disabled() ? tr('Enable') : tr('Disable')}
        </button>
        <button
          type="button"
          class="btn-ghost btn-danger"
          data-action="delete"
          disabled={props.p.bundled}
          title={
            props.p.bundled
              ? tr('Bundled plugins come with Opcode and cannot be deleted: disable it instead')
              : tr('Delete this plugin for good: its folder and stored data go to the Recycle Bin')
          }
          onClick={act(() => uninstall(id()))}
        >
          <Icon name="trash" size={13} /> {tr('Delete')}
        </button>
      </div>
    </li>
  );
}

export function PluginsPanel(): JSX.Element {
  const groups = () => {
    const list = plugins();
    return [
      [tr('Needs approval'), list.filter((p) => pluginViews[p.manifest.id]?.status === 'needs-approval')],
      [
        tr('In development'),
        list.filter((p) => p.source === 'dev' && pluginViews[p.manifest.id]?.status !== 'needs-approval'),
      ],
      [
        tr('Installed'),
        list.filter((p) => p.source === 'user' && pluginViews[p.manifest.id]?.status !== 'needs-approval'),
      ],
      [tr('Bundled'), list.filter((p) => p.bundled)],
    ] as const;
  };
  return (
    <div class="panel-scroll plugins-panel">
      <div class="panel-toolbar">
        <span class="panel-caption">{tr('Plugins')}</span>
        <span class="bl-spacer" />
        <button
          type="button"
          class="icon-btn"
          title={tr('Install from an .opx file')}
          aria-label={tr('Install plugin from file')}
          onClick={() => void installFromFile()}
        >
          <Icon name="newFile" size={14} />
        </button>
        <button
          type="button"
          class="icon-btn"
          title={tr('New Plugin with Claude')}
          aria-label={tr('New Plugin with Claude')}
          onClick={() => run('claude.newPlugin')}
          data-action="new-plugin"
        >
          <Icon name="plugins" size={14} />
        </button>
        <button
          type="button"
          class="icon-btn"
          title={tr('Rescan plugins')}
          aria-label={tr('Rescan plugins')}
          onClick={() => run('plugins.rescan')}
        >
          <Icon name="refresh" size={14} />
        </button>
      </div>
      <For each={groups()}>
        {([title, list]) => (
          <Show when={list.length}>
            <div class="panel-toolbar">
              <span class="panel-caption">{title}</span>
            </div>
            <ul class="plugin-list">
              <For each={list}>{(p) => <Card p={p} />}</For>
            </ul>
          </Show>
        )}
      </For>
      <Show when={pluginProblems().length}>
        <div class="panel-toolbar">
          <span class="panel-caption">{tr('Problems')}</span>
        </div>
        <ul class="plugin-list">
          <For each={pluginProblems()}>
            {(pr) => (
              <li class="plugin-card plugin-problem" data-problem={pr.plugin ?? ''}>
                <div class="plugin-head">
                  <Icon name="warning" size={14} />
                  <span class="plugin-name">{pr.plugin ?? tr('unknown')}</span>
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
