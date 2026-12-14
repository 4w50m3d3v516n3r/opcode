import { createMemo, For, type JSX, Show } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { openFile, relativePath } from '../workspace/workspace.ts';
import { type Problem, problems } from './problems.ts';

const ORDER = { error: 0, warning: 1, info: 2, hint: 3 };
const ICON = { error: 'error', warning: 'warning', info: 'info', hint: 'info' } as const;

export function ProblemsPanel(): JSX.Element {
  const files = createMemo(() =>
    Object.values(problems)
      .map((f) => ({
        path: f.path,
        items: Object.values(f.byOwner)
          .flat()
          .sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.line - b.line),
      }))
      .filter((f) => f.items.length)
      .sort((a, b) => a.path.localeCompare(b.path)),
  );
  return (
    <div class="problems-panel panel-scroll">
      <Show
        when={files().length}
        fallback={
          <div class="placeholder">
            <Icon name="success" size={22} />
            <p>{tr('No problems detected in open files.')}</p>
          </div>
        }
      >
        <For each={files()}>
          {(f) => (
            <div class="problem-file">
              <div class="problem-file-head">
                <span class="search-file-name">{relativePath(f.path)}</span>
                <span class="search-count">{f.items.length}</span>
              </div>
              <For each={f.items}>
                {(p: Problem) => (
                  <button
                    type="button"
                    class={`problem problem-${p.severity}`}
                    onClick={() =>
                      openFile(f.path, {
                        line: p.line,
                        column: p.column,
                        endColumn: p.endLine === p.line ? p.endColumn : undefined,
                      })
                    }
                  >
                    <Icon name={ICON[p.severity]} size={14} />
                    <span class="problem-msg">{p.message}</span>
                    <span class="problem-src">
                      {p.source}
                      {p.code ? `(${p.code})` : ''} [{p.line}, {p.column}]
                    </span>
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}
