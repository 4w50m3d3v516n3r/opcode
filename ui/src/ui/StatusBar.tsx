import { type JSX, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { currentTheme } from '../core/theme.ts';
import { pluginViews } from '../plugins/host.ts';
import { pendingChord } from '../workbench/keys.ts';
import { Icon } from './Icon.tsx';

export function StatusBar(props: { version: string }): JSX.Element {
  const counts = () => {
    const v = Object.values(pluginViews).filter((p) => p.status !== 'static');
    return {
      total: v.length,
      active: v.filter((p) => p.status === 'active').length,
      broken: v.filter((p) => p.status === 'failed' || p.status === 'crashed').length,
    };
  };
  return (
    <footer class="statusbar" role="status">
      <button type="button" class="sb-item" title="Toolchain setup arrives in milestone M2" disabled>
        <Icon name="chip" size={13} />
        <span>Toolchains: not configured</span>
      </button>
      <Show when={pendingChord()}>
        <span class="sb-item sb-chord">({pendingChord()}) waiting for second key…</span>
      </Show>
      <div class="sb-spacer" />
      <button type="button" class="sb-item" onClick={() => run('workbench.showPlugins')} title="Plugins">
        <Icon name="plugins" size={13} />
        <span>
          {counts().active}/{counts().total} active
        </span>
        <Show when={counts().broken > 0}>
          <span class="sb-badge">{counts().broken}</span>
        </Show>
      </button>
      <button type="button" class="sb-item" onClick={() => run('workbench.selectTheme')} title="Color theme">
        <Icon name="theme" size={13} />
        <span>{currentTheme()?.label ?? '—'}</span>
      </button>
      <span class="sb-item sb-muted">v{props.version}</span>
    </footer>
  );
}
