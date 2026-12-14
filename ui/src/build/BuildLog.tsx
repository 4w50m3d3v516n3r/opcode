import { createMemo, createSignal, For, type JSX, Show } from 'solid-js';
import { run } from '../core/commands.ts';
import { mark, tr, trn } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { createOutputMenu } from '../ui/outputMenu.tsx';
import { openFile, relativePath } from '../workspace/workspace.ts';
import { build, cancelBuild, type LogLine, toggleSection } from './build.ts';

/** The steps of a build; the other sections are named after their target. */
const STEPS = [mark('Configure'), mark('Build'), mark('Rebuild'), mark('Clean'), mark('Test')];
const sectionTitle = (name: string) => (STEPS.includes(name) ? tr(name) : name);

function LineView(props: { line: LogLine }): JSX.Element {
  const p = () => props.line.problem;
  return (
    <Show when={p()} fallback={<div class={`bl-line bl-${props.line.stream}`}>{props.line.text}</div>}>
      {(problem) => (
        <button
          type="button"
          class={`bl-line bl-link bl-${problem().severity}`}
          title={tr('Open {0}', `${problem().file}${problem().line ? `:${problem().line}` : ''}`)}
          onClick={() =>
            void openFile(
              problem().file,
              problem().line ? { line: problem().line, column: Math.max(problem().column, 1) } : undefined,
            )
          }
        >
          {props.line.text}
        </button>
      )}
    </Show>
  );
}

function Timings(): JSX.Element {
  const rows = createMemo(() => (build.last?.timings ?? []).filter((t) => t.ms > 0).slice(0, 50));
  const max = createMemo(() => Math.max(1, ...rows().map((r) => r.ms)));
  return (
    <Show
      when={rows().length}
      fallback={<p class="bl-empty">{tr('Build a project to see per-file compile times.')}</p>}
    >
      <table class="bl-timings">
        <thead>
          <tr>
            <th>{tr('File')}</th>
            <th class="num">{tr('Time')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <For each={rows()}>
            {(t) => (
              <tr>
                <td class="bl-tfile" title={t.output}>
                  <Show when={t.source} fallback={t.output}>
                    {(src) => (
                      <button type="button" class="btn-link" onClick={() => void openFile(src())}>
                        {relativePath(src())}
                      </button>
                    )}
                  </Show>
                </td>
                <td class="num">{t.ms >= 1000 ? `${(t.ms / 1000).toFixed(2)} s` : `${t.ms} ms`}</td>
                <td class="bl-bar-cell">
                  <span class="bl-bar" style={{ width: `${(t.ms / max()) * 100}%` }} />
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </Show>
  );
}

export function BuildLog(): JSX.Element {
  const [tab, setTab] = createSignal<'log' | 'timings'>('log');
  const menu = createOutputMenu(tr('Build Log'), 'build.clearLog');
  const status = () => {
    if (build.running) return { text: tr('Building…'), cls: 'running' };
    const l = build.last;
    if (!l) return { text: tr('No build yet'), cls: 'idle' };
    if (l.cancelled) return { text: tr('Cancelled'), cls: 'idle' };
    const secs = `${(l.durationMs / 1000).toFixed(1)} s`;
    if (l.ok)
      return {
        text: l.warnings
          ? trn(l.warnings, 'Succeeded in {1}, {0} warning', 'Succeeded in {1}, {0} warnings', secs)
          : tr('Succeeded in {0}', secs),
        cls: 'ok',
      };
    return {
      text: l.errors
        ? trn(l.errors, 'Failed with {0} error ({1})', 'Failed with {0} errors ({1})', secs)
        : tr('Failed ({0})', secs),
      cls: 'failed',
    };
  };
  return (
    <div class="build-log" data-build-status={status().cls}>
      <div class="bl-toolbar">
        <div class="bl-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab() === 'log'}
            classList={{ active: tab() === 'log' }}
            onClick={() => setTab('log')}
          >
            {tr('Log')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab() === 'timings'}
            classList={{ active: tab() === 'timings' }}
            onClick={() => setTab('timings')}
          >
            {tr('Slowest files')}
          </button>
        </div>
        <span class={`bl-status bl-status-${status().cls}`}>
          <Show when={build.running}>
            <span class="spinner" />
          </Show>
          {status().text}
        </span>
        <span class="bl-spacer" />
        <Show when={build.running}>
          <button type="button" class="btn-ghost" onClick={cancelBuild}>
            {tr('Cancel')}
          </button>
        </Show>
        <button
          type="button"
          class="icon-btn"
          title={tr('Clear Build Log')}
          aria-label={tr('Clear Build Log')}
          onClick={() => run('build.clearLog')}
        >
          <Icon name="clearAll" size={14} />
        </button>
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the menu's commands are in the palette and on the button */}
      <div class="bl-body panel-scroll" onContextMenu={menu.onContextMenu}>
        <Show when={tab() === 'log'} fallback={<Timings />}>
          <Show
            when={build.sections.length}
            fallback={<p class="bl-empty">{tr('Build output appears here (Ctrl+Shift+B builds).')}</p>}
          >
            <For each={build.sections}>
              {(s) => (
                <section class="bl-section" data-section={s.name}>
                  <button
                    type="button"
                    class="bl-section-head"
                    onClick={() => toggleSection(s.name)}
                    aria-expanded={!s.collapsed}
                  >
                    <span class="bl-chevron" classList={{ collapsed: s.collapsed }}>
                      <Icon name="chevronDown" size={12} />
                    </span>
                    <span class="bl-section-name">{sectionTitle(s.name)}</span>
                    <Show when={s.errors}>
                      <span class="bl-count error">
                        <Icon name="error" size={12} /> {s.errors}
                      </span>
                    </Show>
                    <Show when={s.warnings}>
                      <span class="bl-count warning">
                        <Icon name="warning" size={12} /> {s.warnings}
                      </span>
                    </Show>
                  </button>
                  <Show when={!s.collapsed}>
                    <div class="bl-lines">
                      <For each={s.lines}>{(l) => <LineView line={l} />}</For>
                    </div>
                  </Show>
                </section>
              )}
            </For>
          </Show>
        </Show>
      </div>
      {menu.view()}
    </div>
  );
}
