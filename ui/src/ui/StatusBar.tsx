import { For, type JSX, Show } from 'solid-js';
import { build, currentProfile } from '../build/build.ts';
import { run } from '../core/commands.ts';
import { cancelTask, tasks } from '../core/tasks.ts';
import { currentTheme } from '../core/theme.ts';
import { cursor } from '../editor/editorHost.ts';
import { tr } from '../i18n/i18n.ts';
import { lspServers } from '../lsp/manager.ts';
import { statusItems } from '../plugins/extras.ts';
import { pluginViews } from '../plugins/host.ts';
import { problemCounts } from '../problems/problems.ts';
import { setup } from '../toolchains/setup.ts';
import { pendingChord } from '../workbench/keys.ts';
import { Icon } from './Icon.tsx';

const ENCODING_LABEL: Record<string, string> = {
  utf8: 'UTF-8',
  'utf8-bom': 'UTF-8 with BOM',
  utf16le: 'UTF-16 LE',
  utf16be: 'UTF-16 BE',
  windows1252: 'Windows 1252',
};

export function StatusBar(props: { version: string }): JSX.Element {
  const counts = () => {
    const v = Object.values(pluginViews).filter((p) => p.status !== 'static');
    return {
      total: v.length,
      active: v.filter((p) => p.status === 'active').length,
      broken: v.filter((p) => p.status === 'failed' || p.status === 'crashed').length,
    };
  };
  const servers = () => Object.entries(lspServers).filter(([, s]) => s.status !== 'stopped');
  const toolchain = () => {
    const st = setup.status;
    const cfg = st?.config;
    switch (st?.quick.state) {
      case 'ready': {
        const sub = cfg?.environment.subsystem?.toUpperCase() ?? 'MinGW-w64';
        return {
          text: `${sub} · GCC ${cfg?.tools.gcc?.version ?? ''}`.trim(),
          cls: 'sb-ok',
          title: tr('Toolchain ready: {0}', cfg?.environment.label),
        };
      }
      case 'stale':
        return {
          text: tr('Toolchain changed: re-validate'),
          cls: 'sb-warn',
          title: tr('Changed since validation: {0}', st.quick.changed.join(', ')),
        };
      case 'incomplete':
        return { text: tr('Toolchain not ready'), cls: 'sb-warn', title: tr('Open Toolchain Setup to fix it') };
      default:
        return { text: tr('Toolchains: not configured'), cls: 'sb-warn', title: tr('Open Toolchain Setup') };
    }
  };
  return (
    <footer class="statusbar" role="status">
      <button
        type="button"
        class={`sb-item ${toolchain().cls}`}
        onClick={() => run('toolchains.setup')}
        title={toolchain().title}
        data-toolchain={setup.status?.quick.state ?? 'unknown'}
      >
        <Icon name="chip" size={13} />
        <span>{toolchain().text}</span>
      </button>
      <Show when={build.info?.runProfiles.length}>
        <button
          type="button"
          class="sb-item"
          onClick={() => run('build.selectRunProfile')}
          title={tr('Run profile (Ctrl+F5 runs it)')}
          data-run-profile={currentProfile() ?? ''}
        >
          <Icon name="play" size={12} />
          <span>{currentProfile()}</span>
        </button>
      </Show>
      <Show when={!build.running && build.last}>
        {(l) => (
          <button
            type="button"
            class={`sb-item ${l().ok ? 'sb-ok' : 'sb-warn'}`}
            onClick={() => run('build.showLog')}
            title={tr('Last build (click for the log)')}
            data-build-result={l().ok ? 'ok' : 'failed'}
          >
            <Icon name={l().ok ? 'success' : 'error'} size={13} />
            <span>{l().ok ? tr('Build succeeded') : l().cancelled ? tr('Build cancelled') : tr('Build failed')}</span>
          </button>
        )}
      </Show>
      <For each={tasks}>
        {(t) => (
          <span class="sb-item sb-task" title={t.message ?? t.title}>
            <Show
              when={t.state === 'running'}
              fallback={<Icon name={t.state === 'done' ? 'success' : 'error'} size={13} />}
            >
              <span class="spinner" />
            </Show>
            {t.title}
            <Show when={t.message}>
              <span class="sb-muted">{t.message}</span>
            </Show>
            <Show when={t.cancellable}>
              <button type="button" class="btn-link" onClick={() => cancelTask(t.id)}>
                {tr('Cancel')}
              </button>
            </Show>
          </span>
        )}
      </For>
      <button type="button" class="sb-item" onClick={() => run('workbench.showProblems')} title={tr('Problems')}>
        <Icon name="error" size={13} />
        <span>{problemCounts().errors}</span>
        <Icon name="warning" size={13} />
        <span>{problemCounts().warnings}</span>
      </button>
      <For each={servers()}>
        {([, s]) => (
          <span
            class={`sb-item sb-lsp lsp-${s.status}`}
            title={s.message ?? `${s.name}: ${s.status}${s.progress ? ` — ${s.progress}` : ''}`}
          >
            <span class="lsp-dot" />
            {s.name}
            <Show when={s.progress}>
              <span class="sb-muted">{s.progress}</span>
            </Show>
          </span>
        )}
      </For>
      <Show when={pendingChord()}>
        <span class="sb-item sb-chord">{tr('({0}) waiting for second key…', pendingChord())}</span>
      </Show>
      <For each={statusItems.filter((i) => (i.alignment ?? 'right') === 'left')}>
        {(i) => (
          <button
            type="button"
            class="sb-item sb-plugin"
            title={i.tooltip ?? i.text}
            data-status-item={`${i.plugin}:${i.id}`}
            onClick={() => i.command && void run(i.command)}
          >
            {i.text}
          </button>
        )}
      </For>
      <div class="sb-spacer" />
      <For each={statusItems.filter((i) => (i.alignment ?? 'right') === 'right')}>
        {(i) => (
          <button
            type="button"
            class="sb-item sb-plugin"
            title={i.tooltip ?? i.text}
            data-status-item={`${i.plugin}:${i.id}`}
            onClick={() => i.command && void run(i.command)}
          >
            {i.text}
          </button>
        )}
      </For>
      <Show when={cursor()}>
        {(c) => (
          <>
            <button
              type="button"
              class="sb-item"
              onClick={() => run('editor.action', { id: 'editor.action.gotoLine' })}
            >
              {tr('Ln {0}, Col {1}', c().line, c().column)}
              <Show when={c().selectionLength}> {tr('({0} selected)', c().selectionLength)}</Show>
            </button>
            <span class="sb-item">{ENCODING_LABEL[c().doc.encoding] ?? c().doc.encoding}</span>
            <span class="sb-item">{c().doc.model.getEOL() === '\r\n' ? 'CRLF' : 'LF'}</span>
            <button
              type="button"
              class="sb-item"
              onClick={() => run('editor.changeLanguage')}
              title={tr('Change language mode')}
            >
              {c().doc.model.getLanguageId()}
            </button>
          </>
        )}
      </Show>
      <button type="button" class="sb-item" onClick={() => run('workbench.showPlugins')} title={tr('Plugins')}>
        <Icon name="plugins" size={13} />
        <span>
          {counts().active}/{counts().total}
        </span>
        <Show when={counts().broken > 0}>
          <span class="sb-badge">{counts().broken}</span>
        </Show>
      </button>
      <button type="button" class="sb-item" onClick={() => run('workbench.selectTheme')} title={tr('Color theme')}>
        <Icon name="theme" size={13} />
        <span>{currentTheme()?.label ?? '—'}</span>
      </button>
      <span class="sb-item sb-muted">v{props.version}</span>
    </footer>
  );
}
