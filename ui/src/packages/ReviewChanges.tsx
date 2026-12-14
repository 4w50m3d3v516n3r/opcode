/** Review Changes: the diff of a package plan, written only on Apply. */

import { For, type JSX, Show } from 'solid-js';
import { tr, trx } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { decideReview, pkg } from './packages.ts';

function DiffLines(props: { diff: string }): JSX.Element {
  const kind = (l: string) =>
    l.startsWith('+++') || l.startsWith('---')
      ? 'diff-file'
      : l.startsWith('@@')
        ? 'diff-hunk'
        : l.startsWith('+')
          ? 'diff-add'
          : l.startsWith('-')
            ? 'diff-del'
            : 'diff-ctx';
  return (
    <pre class="diff">
      <For each={props.diff.replace(/\n$/, '').split('\n')}>{(l) => <div class={kind(l)}>{l || ' '}</div>}</For>
    </pre>
  );
}

export function ReviewChanges(): JSX.Element {
  return (
    <div class="setup panel-scroll pkg-review">
      <Show
        when={pkg.review}
        fallback={<p class="muted pkg-empty">{tr('Nothing to review. Add a package from the Packages panel.')}</p>}
      >
        {(plan) => (
          <div class="setup-inner">
            <header class="setup-header">
              <div>
                <h1>{tr('Review changes')}</h1>
                <p class="muted">
                  {trx('Target {0}. Nothing is written until you apply.', <code>{plan().target}</code>)}
                </p>
              </div>
            </header>
            <Show when={plan().notes.length}>
              <ul class="pkg-notes">
                <For each={plan().notes}>
                  {(n) => (
                    <li>
                      <Icon name="info" size={13} /> {n}
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <Show when={plan().alternatives.length}>
              <ul class="pkg-notes">
                <For each={plan().alternatives}>
                  {([name, alts]) => (
                    <li>
                      {trx(
                        '{0} also offers {1}; edit target_link_libraries to use them.',
                        name,
                        <code>{alts.join(', ')}</code>,
                      )}
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <For each={plan().files}>
              {(f) => (
                <section class="setup-card pkg-file" data-file={f.path}>
                  <h2>
                    {f.path}
                    <Show when={f.oldText === null}>
                      <span class="pill">{tr('new file')}</span>
                    </Show>
                  </h2>
                  <DiffLines diff={f.diff} />
                </section>
              )}
            </For>
            <div class="row-gap np-actions">
              <span class="bl-spacer" />
              <button type="button" class="btn-ghost" onClick={() => decideReview(false)} data-action="cancel-plan">
                {tr('Cancel')}
              </button>
              <button type="button" class="btn-primary" onClick={() => decideReview(true)} data-action="apply-plan">
                {tr('Apply')}
              </button>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
