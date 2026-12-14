/** Assembly (Intel/AT&T) and preprocessed output of a C/C++ file, built with
 * the file's real compile flags (spec section 6). */

import type * as Monaco from 'monaco-editor';
import { createEffect, createSignal, type JSX, on, onCleanup, onMount, Show } from 'solid-js';
import { createStore } from 'solid-js/store';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { onCursor } from '../editor/editorHost.ts';
import type { MonacoApi } from '../editor/monaco.ts';
import { languageForPath, loadMonaco } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { Icon } from '../ui/Icon.tsx';
import { layoutActions } from '../workbench/layoutStore.ts';
import { basename, dirname, joinPath, openFile } from '../workspace/workspace.ts';
import { buildApi, type ViewKind, type ViewResult } from './api.ts';

const [view, setView] = createStore<{
  file: string | null;
  kind: ViewKind;
  hideDirectives: boolean;
  result: ViewResult | null;
  loading: boolean;
  error: string | null;
}>({ file: null, kind: 'asmIntel', hideDirectives: true, result: null, loading: false, error: null });

export const codeView = view;

export async function showCodeView(file: string, kind: ViewKind): Promise<void> {
  setView({ file, kind, loading: true, error: null });
  layoutActions.reveal('code-view');
  try {
    const result = await buildApi.view(file, kind);
    setView({ result, loading: false, error: result.ok ? null : result.stderr.trim() || tr('The compiler failed.') });
  } catch (e) {
    setView({ result: null, loading: false, error: String(e) });
  }
}

const NOISE =
  /^\s*\.(loc|loc_mark_labels|cfi_\w+|file\s+\d+|uleb128|sleb128|ident|LVU\d+|LVL\d+)\b|^\.(LVL|LVU|Ldebug|LASF|LLST|LLRL|Letext|Ltext|LBB|LBE|LBI|LVUS)\w*:/;

/** Drop debug noise; returns the kept text and kept → original line numbers. */
export function filterAsm(text: string): { text: string; orig: number[] } {
  const lines = text.split('\n');
  const out: string[] = [];
  const orig: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i] ?? '';
    if (/^\s*\.section\s+\.debug_/.test(l)) break; // debug sections follow the code
    if (NOISE.test(l)) continue;
    out.push(l);
    orig.push(i + 1);
  }
  return { text: out.join('\n'), orig };
}

/** "Save as GAS file": the compiler output becomes an editable .s file. `path`
 * skips the save dialog (automation, the Command Bus). */
export async function saveAsGas(path?: string): Promise<string | undefined> {
  const file = view.file;
  const r = view.result;
  if (!file || !r?.ok) return undefined;
  const { save } = await import('@tauri-apps/plugin-dialog');
  const stem = basename(file).replace(/\.[^.]+$/, '');
  const suggested = joinPath(dirname(file), `${stem}${view.kind === 'asmAtt' ? '_att' : '_intel'}.s`);
  const target =
    path ?? (await save({ defaultPath: suggested, filters: [{ name: tr('GAS source'), extensions: ['s', 'S'] }] }));
  if (!target) return undefined;
  const header = `/* Generated from ${basename(file)} by GCC (${view.kind === 'asmAtt' ? 'AT&T' : 'Intel'} syntax) in Opcode.\n   ${r.command}\n   This is now an ordinary GAS source file: edit it and add it to the build. */\n`;
  try {
    await ipc.fsWrite(target, header + r.text, 'utf8');
    await openFile(target);
    return target;
  } catch (e) {
    notify({ message: tr('Could not save the GAS file'), detail: String(e), severity: 'error' });
    return undefined;
  }
}

export function CodeView(): JSX.Element {
  let host!: HTMLDivElement;
  let editor: Monaco.editor.IStandaloneCodeEditor | undefined;
  let monaco: MonacoApi | undefined;
  let decorations: Monaco.editor.IEditorDecorationsCollection | undefined;
  /** Shown line → original line, and original asm line → source line. */
  let shownToOrig: number[] = [];
  let origToSource = new Map<number, number>();
  const [ready, setReady] = createSignal(false);

  onMount(async () => {
    monaco = await loadMonaco();
    editor = monaco.editor.create(host, {
      readOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderLineHighlight: 'line',
      fontSize: 13,
      useShadowDOM: false, // context menu colours (see editorHost.ts)
    });
    decorations = editor.createDecorationsCollection();
    editor.onMouseDown((e) => {
      // Double-click an instruction: jump to its source line.
      if (e.event.detail !== 2 || !e.target.position || !view.file) return;
      const orig = shownToOrig[e.target.position.lineNumber - 1] ?? e.target.position.lineNumber;
      const src = origToSource.get(orig);
      if (src) void openFile(view.file, { line: src });
    });
    setReady(true);
  });
  onCleanup(() => editor?.dispose());

  createEffect(
    on([ready, () => view.result, () => view.hideDirectives, () => view.kind], () => {
      if (!ready() || !editor || !monaco) return;
      const r = view.result;
      const text = r?.text ?? '';
      const asm = view.kind !== 'preprocessed';
      let shown = text;
      shownToOrig = text.split('\n').map((_, i) => i + 1);
      if (asm && view.hideDirectives) {
        const f = filterAsm(text);
        shown = f.text;
        shownToOrig = f.orig;
      }
      origToSource = new Map(r?.map?.lines ?? []);
      const lang = asm ? 'gas' : languageForPath(view.file ?? 'x.c');
      const old = editor.getModel();
      editor.setModel(monaco.editor.createModel(shown, lang));
      old?.dispose();
      decorations?.clear();
    }),
  );

  // Source cursor → highlight the matching instructions.
  onCleanup(
    onCursor((c) => {
      if (!editor || !monaco || !view.file || view.kind === 'preprocessed') return;
      if (c.doc.path.toLowerCase() !== view.file.toLowerCase()) return;
      const ranges: Monaco.editor.IModelDeltaDecoration[] = [];
      shownToOrig.forEach((orig, i) => {
        if (origToSource.get(orig) === c.line)
          ranges.push({
            range: new monaco!.Range(i + 1, 1, i + 1, 1),
            options: { isWholeLine: true, className: 'cv-linked-line', linesDecorationsClassName: 'cv-linked-gutter' },
          });
      });
      decorations?.set(ranges);
      const first = ranges[0];
      if (first) editor.revealLineInCenterIfOutsideViewport(first.range.startLineNumber);
    }),
  );

  const isAsm = () => view.kind !== 'preprocessed';
  return (
    <div class="code-view" data-kind={view.kind}>
      <div class="cv-toolbar">
        <span class="cv-title">
          {isAsm() ? tr('Assembly') : tr('Preprocessed')}:{' '}
          <strong>{view.file ? basename(view.file) : tr('no file')}</strong>
        </span>
        <Show when={isAsm()}>
          <div class="cv-seg" role="group" aria-label={tr('Syntax')}>
            <button
              type="button"
              classList={{ active: view.kind === 'asmIntel' }}
              onClick={() => view.file && void showCodeView(view.file, 'asmIntel')}
            >
              Intel
            </button>
            <button
              type="button"
              classList={{ active: view.kind === 'asmAtt' }}
              onClick={() => view.file && void showCodeView(view.file, 'asmAtt')}
            >
              AT&T
            </button>
          </div>
          <label class="check small">
            <input
              type="checkbox"
              checked={view.hideDirectives}
              onChange={(e) => setView('hideDirectives', e.currentTarget.checked)}
            />
            {tr('Hide debug directives')}
          </label>
        </Show>
        <span class="bl-spacer" />
        <button
          type="button"
          class="btn-ghost"
          disabled={!view.file || view.loading}
          onClick={() => view.file && void showCodeView(view.file, view.kind)}
        >
          <Icon name="refresh" size={13} /> {tr('Refresh')}
        </button>
        <Show when={isAsm()}>
          <button
            type="button"
            class="btn-ghost"
            disabled={!view.result?.ok}
            onClick={() => void saveAsGas()}
            data-action="save-gas"
          >
            {tr('Save as GAS file…')}
          </button>
        </Show>
      </div>
      <Show when={view.loading}>
        <p class="cv-note">
          <span class="spinner" /> {tr('Compiling…')}
        </p>
      </Show>
      <Show when={view.error}>
        <pre class="cv-error">{view.error}</pre>
      </Show>
      <Show when={view.result?.command}>
        <p class="cv-command" title={view.result?.command}>
          <code>{view.result?.command}</code>
        </p>
      </Show>
      <div class="cv-editor" ref={host} />
    </div>
  );
}
