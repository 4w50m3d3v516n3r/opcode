/**
 * Refactoring Preview (refactoring spec §6, ADR-017): warnings and blockers,
 * a confidence badge, the changed files with a checkbox per change, and a
 * side-by-side diff. Unchecking a change re-validates the plan in the core.
 */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createEffect, For, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { formatKey } from '../core/keybindings.ts';
import { languageForPath, loadMonaco } from '../editor/monaco.ts';
import { mark, tr } from '../i18n/i18n.ts';
import { keyFor } from '../workbench/keys.ts';
import { basename, relativePath } from '../workspace/workspace.ts';
import type { Confidence, FileChange, Note, RefactorPlan, RenameOptions } from './api.ts';
import {
  applyPreview,
  cancelPreview,
  keepApplied,
  lastRenameOptions,
  preview,
  rerunRename,
  rollbackApplied,
  setSelected,
  showFile,
} from './refactor.ts';

const CONFIDENCE: Record<Confidence, string> = {
  safe: mark('Safe'),
  needsReview: mark('Needs review'),
  unsafe: mark('Unsafe'),
};

function selectedSet(plan: RefactorPlan): Set<number> {
  return new Set(plan.selected ?? plan.files.flatMap((f) => f.edits.map((e) => e.id)));
}

function toggle(plan: RefactorPlan, ids: number[], on: boolean): void {
  const all = plan.files.flatMap((f) => f.edits.map((e) => e.id));
  const set = selectedSet(plan);
  for (const id of ids) {
    if (on) set.add(id);
    else set.delete(id);
  }
  void setSelected(set.size === all.length ? null : all.filter((id) => set.has(id)));
}

function fileTag(f: FileChange): string | undefined {
  if (f.renamedFrom) return tr('renamed from {0}', basename(f.renamedFrom));
  if (f.before === null) return tr('new file');
  if (f.after === null) return 'deleted';
  return undefined;
}

function snippet(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (!one) return tr('remove text');
  return one.length > 60 ? `${one.slice(0, 57)}…` : one;
}

function Notes(props: { items: Note[]; kind: 'blocker' | 'warning' }): JSX.Element {
  return (
    <For each={props.items}>
      {(n) => (
        <li class={`rf-note rf-note-${props.kind}`} data-code={n.code}>
          {n.message}
        </li>
      )}
    </For>
  );
}

function FileRow(props: { plan: RefactorPlan; file: FileChange }): JSX.Element {
  const ids = () => props.file.edits.map((e) => e.id);
  const sel = () => selectedSet(props.plan);
  const count = () => ids().filter((id) => sel().has(id)).length;
  let box: HTMLInputElement | undefined;
  createEffect(() => {
    if (box) box.indeterminate = count() > 0 && count() < ids().length;
  });
  const active = () => preview.file === props.file.path;
  return (
    <li class="rf-file" data-path={props.file.path} data-active={active()}>
      <div class="rf-row" classList={{ active: active() }}>
        <input
          ref={box}
          type="checkbox"
          aria-label={tr('Apply the changes in {0}', basename(props.file.path))}
          checked={ids().length === 0 || count() > 0}
          disabled={ids().length === 0 || preview.applied}
          onChange={(e) => toggle(props.plan, ids(), e.currentTarget.checked)}
        />
        <button type="button" class="rf-file-name" onClick={() => showFile(props.file.path)}>
          <span>{basename(props.file.path)}</span>
          <span class="rf-dir">{relativePath(props.file.path)}</span>
          <Show when={fileTag(props.file)}>{(t) => <span class="pill">{t()}</span>}</Show>
          <Show when={props.file.origin === 'buffer'}>
            <span class="pill" title={tr('Open in the editor: the change stays unsaved')}>
              {tr('open')}
            </span>
          </Show>
        </button>
      </div>
      <Show when={props.file.edits.length > 1 || props.file.edits.some((e) => e.label)}>
        <ul class="rf-edits">
          <For each={props.file.edits}>
            {(e) => (
              <li class="rf-row rf-edit" data-edit={e.id}>
                <input
                  type="checkbox"
                  disabled={preview.applied}
                  aria-label={tr('Apply the change at line {0}', e.range.start.line + 1)}
                  checked={sel().has(e.id)}
                  onChange={(ev) => toggle(props.plan, [e.id], ev.currentTarget.checked)}
                />
                <button type="button" onClick={() => showFile(props.file.path, e.range.start.line + 1)}>
                  <span class="rf-line">{tr('Line {0}', e.range.start.line + 1)}</span> {snippet(e.newText)}
                  <Show when={e.label}>{(l) => <span class="pill rf-flag">{l()}</span>}</Show>
                </button>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </li>
  );
}

function Diff(): JSX.Element {
  let host: HTMLDivElement | undefined;
  let diff: Monaco.editor.IStandaloneDiffEditor | undefined;
  let models: Monaco.editor.ITextModel[] = [];
  let m: typeof Monaco | undefined;

  const update = () => {
    const plan = preview.plan;
    const f = plan?.files.find((x) => x.path === preview.file);
    if (!diff || !m || !f) return;
    const lang = languageForPath(f.path);
    const [o, n] = models;
    if (o && n && o.getLanguageId() === lang) {
      if (o.getValue() !== (f.before ?? '')) o.setValue(f.before ?? '');
      if (n.getValue() !== (f.after ?? '')) n.setValue(f.after ?? '');
    } else {
      for (const x of models) x.dispose();
      models = [m.editor.createModel(f.before ?? '', lang), m.editor.createModel(f.after ?? '', lang)];
      diff.setModel({
        original: models[0] as Monaco.editor.ITextModel,
        modified: models[1] as Monaco.editor.ITextModel,
      });
    }
    const line = preview.line;
    if (line) diff.getOriginalEditor().revealLineInCenter(line);
  };

  onMount(async () => {
    m = await loadMonaco();
    if (!host) return;
    diff = m.editor.createDiffEditor(host, {
      readOnly: true,
      originalEditable: false,
      renderSideBySide: true,
      useInlineViewWhenSpaceIsLimited: false,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderOverviewRuler: false,
      theme: 'opcode',
    });
    update();
  });
  createEffect(
    on(
      () => [preview.plan, preview.file, preview.line],
      () => update(),
    ),
  );
  onCleanup(() => {
    diff?.dispose();
    for (const x of models) x.dispose();
  });
  return <div class="rf-diff" ref={host} />;
}

/** Options of an engine rename; changing one plans the rename again. */
function RenameOptionsBar(): JSX.Element {
  const opts = () => lastRenameOptions();
  const box = (key: keyof RenameOptions, label: string, title: string) => (
    <label class="rf-option" title={title}>
      <input
        type="checkbox"
        data-option={key}
        checked={opts()?.[key] ?? false}
        disabled={preview.checking || preview.replanning}
        onChange={(e) => void rerunRename({ [key]: e.currentTarget.checked })}
      />
      {label}
    </label>
  );
  return (
    <div class="rf-options">
      {box('overloads', tr('Overloads'), tr('Also rename the other functions of this name in the same scope'))}
      {box('comments', tr('Comments'), tr('Also rename the name in comments'))}
      {box('strings', tr('Strings'), tr('Also rename the name in string literals'))}
    </div>
  );
}

export function PreviewPanel(): JSX.Element {
  const key = (cmd: string) => {
    const k = keyFor(cmd);
    return k ? ` (${formatKey(k)})` : '';
  };
  return (
    <div class="rf-preview">
      <Show
        when={preview.plan}
        fallback={
          <div class="placeholder">
            <p>{tr('No refactoring to preview.')}</p>
            <p class="rf-hint">
              {tr('Choose one from Edit > Refactor{0} or the light bulb.', key('refactor.quickActions'))}
            </p>
          </div>
        }
      >
        {(plan) => (
          <>
            <div class="rf-head">
              <div class="rf-title">
                <span class="rf-name">{plan().title}</span>
                <Show
                  when={preview.applied}
                  fallback={
                    <span class={`rf-badge rf-${plan().confidence}`} data-confidence={plan().confidence}>
                      {tr(CONFIDENCE[plan().confidence])}
                    </span>
                  }
                >
                  <span class="rf-badge rf-unsafe" data-confidence="applied">
                    {tr('Applied · verification failed')}
                  </span>
                </Show>
                <Show when={plan().source === 'ai'}>
                  <span class="rf-badge rf-ai">{tr('AI-generated')}</span>
                </Show>
                <span class="rf-meta">
                  {preview.applied
                    ? ''
                    : preview.checking
                      ? tr('Checking…')
                      : plan().checked
                        ? tr('Parses without new errors')
                        : ''}
                </span>
              </div>
              <Show
                when={preview.verify}
                fallback={
                  <div class="rf-actions">
                    <button
                      type="button"
                      class="btn-primary"
                      data-action="apply"
                      disabled={plan().blockers.length > 0 || preview.applying || plan().files.length === 0}
                      onClick={() => void applyPreview()}
                    >
                      {preview.applying ? tr('Applying…') : tr('Apply')}
                    </button>
                    <button type="button" class="btn-ghost" data-action="cancel" onClick={cancelPreview}>
                      {tr('Cancel')}
                    </button>
                  </div>
                }
              >
                {(v) => (
                  <div class="rf-actions">
                    <button
                      type="button"
                      class="btn-primary"
                      data-action="rollback"
                      disabled={v().rollingBack}
                      onClick={() => void rollbackApplied()}
                    >
                      {v().rollingBack ? tr('Rolling back…') : tr('Roll back')}
                    </button>
                    <button type="button" class="btn-ghost" data-action="keep" onClick={keepApplied}>
                      {tr('Keep')}
                    </button>
                  </div>
                )}
              </Show>
            </div>
            <Show when={preview.verify}>
              {(v) => (
                <ul class="rf-notes rf-verify" data-level={v().level}>
                  <li class="rf-note rf-note-blocker" data-code="verification">
                    {v().level === 'test'
                      ? tr('Applied, but the build or the tests failed where they did not before:')
                      : tr('Applied, but the build failed where it did not before:')}
                  </li>
                  <For each={v().failures.slice(0, 20)}>
                    {(f) => <li class="rf-note rf-note-blocker rf-failure">{f}</li>}
                  </For>
                </ul>
              )}
            </Show>
            <Show
              when={!preview.applied && plan().kind === 'rename' && plan().source === 'engine' && lastRenameOptions()}
            >
              <RenameOptionsBar />
            </Show>
            <Show when={plan().blockers.length || plan().warnings.length || preview.error}>
              <ul class="rf-notes">
                <Show when={preview.error}>{(e) => <li class="rf-note rf-note-blocker">{e()}</li>}</Show>
                <Notes items={plan().blockers} kind="blocker" />
                <Notes items={plan().warnings} kind="warning" />
              </ul>
            </Show>
            <Show when={plan().steps.length}>
              <ol class="rf-steps">
                <For each={plan().steps}>{(s) => <li>{s}</li>}</For>
              </ol>
            </Show>
            <div class="rf-body">
              <ul class="rf-tree" aria-label={tr('Changed files')}>
                <For each={plan().files}>{(f) => <FileRow plan={plan()} file={f} />}</For>
              </ul>
              <Diff />
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
