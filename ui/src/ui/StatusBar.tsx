import { For, type JSX, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { currentTheme } from '../core/theme.ts';
import { cursor } from '../editor/editorHost.ts';
import { lspServers } from '../lsp/manager.ts';
import { pluginViews } from '../plugins/host.ts';
import { problemCounts } from '../problems/problems.ts';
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
  return (
    <footer class="statusbar" role="status">
      <button type="button" class="sb-item" onClick={() => run('workbench.showProblems')} title="Problems">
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
        <span class="sb-item sb-chord">({pendingChord()}) waiting for second key…</span>
      </Show>
      <div class="sb-spacer" />
      <Show when={cursor()}>
        {(c) => (
          <>
            <button
              type="button"
              class="sb-item"
              onClick={() => run('editor.action', { id: 'editor.action.gotoLine' })}
            >
              Ln {c().line}, Col {c().column}
              <Show when={c().selectionLength}> ({c().selectionLength} selected)</Show>
            </button>
            <span class="sb-item">{ENCODING_LABEL[c().doc.encoding] ?? c().doc.encoding}</span>
            <span class="sb-item">{c().doc.model.getEOL() === '\r\n' ? 'CRLF' : 'LF'}</span>
            <button
              type="button"
              class="sb-item"
              onClick={() => run('editor.changeLanguage')}
              title="Change language mode"
            >
              {c().doc.model.getLanguageId()}
            </button>
          </>
        )}
      </Show>
      <button type="button" class="sb-item" onClick={() => run('workbench.showPlugins')} title="Plugins">
        <Icon name="plugins" size={13} />
        <span>
          {counts().active}/{counts().total}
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
