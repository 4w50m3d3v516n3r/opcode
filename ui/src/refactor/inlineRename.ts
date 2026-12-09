/**
 * Inline rename (refactoring spec §5): F2 opens an input over the name, every
 * occurrence in the file is highlighted, and a counter shows the uses in
 * other files. Enter applies when the engine rates the plan Safe (otherwise
 * the preview opens), Shift+Enter always opens the preview, Escape cancels.
 * Typing only touches the input, so a keystroke costs nothing (§6 budget).
 */
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { notify } from '../core/notifications.ts';
import type { Doc } from '../editor/documents.ts';
import { keyOf } from '../editor/documents.ts';
import { applyPlan, occurrencesAt, previewPlan, renameAt } from './refactor.ts';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

let active: { close: () => void } | null = null;

/** The open inline rename, if any (tests and the key handler). */
export function inlineRenameOpen(): boolean {
  return active !== null;
}

export function startInlineRename(
  m: typeof Monaco,
  ed: Monaco.editor.ICodeEditor,
  doc: Doc,
  word: Monaco.editor.IWordAtPosition,
  position: Monaco.Position,
): void {
  active?.close();
  const line = position.lineNumber;
  const start = word.startColumn;
  const oldName = word.word;

  const node = document.createElement('div');
  node.className = 'rf-inline-rename';
  const input = document.createElement('input');
  input.className = 'rf-inline-input';
  input.value = oldName;
  input.spellcheck = false;
  input.setAttribute('aria-label', `Rename '${oldName}'`);
  const count = document.createElement('div');
  count.className = 'rf-inline-count';
  count.textContent = 'Finding uses…';
  const hint = document.createElement('div');
  hint.className = 'rf-inline-hint';
  hint.textContent = 'Enter to rename, Shift+Enter to preview';
  node.append(input, count, hint);

  const widget: Monaco.editor.IContentWidget = {
    allowEditorOverflow: true,
    getId: () => 'opcode.inlineRename',
    getDomNode: () => node,
    getPosition: () => ({
      position: { lineNumber: line, column: start },
      preference: [m.editor.ContentWidgetPositionPreference.ABOVE, m.editor.ContentWidgetPositionPreference.BELOW],
    }),
  };
  ed.addContentWidget(widget);
  const decorations = ed.createDecorationsCollection([
    {
      range: new m.Range(line, start, line, word.endColumn),
      options: { className: 'rf-rename-occurrence' },
    },
  ]);

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    decorations.clear();
    ed.removeContentWidget(widget);
    if (active?.close === close) active = null;
  };
  active = { close };

  void occurrencesAt(doc, line - 1, start - 1).then(({ ranges, files }) => {
    if (closed) return;
    if (ranges.length) {
      decorations.set(
        ranges.map((r) => ({
          range: new m.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1),
          options: { className: 'rf-rename-occurrence' },
        })),
      );
    }
    const here = Math.max(ranges.length, 1);
    const otherFiles = [...files.keys()].filter((k) => k !== keyOf(doc.path));
    const elsewhere = otherFiles.reduce((n, k) => n + (files.get(k) ?? 0), 0);
    count.textContent =
      `${here} in this file` +
      (otherFiles.length
        ? ` · ${elsewhere} in ${otherFiles.length} other file${otherFiles.length === 1 ? '' : 's'}`
        : '');
    count.dataset.files = String(otherFiles.length);
  });

  const commit = async (preview: boolean) => {
    const newName = input.value.trim();
    if (newName === oldName) return close();
    if (!IDENTIFIER.test(newName)) {
      node.classList.add('invalid');
      hint.textContent = 'Enter a C/C++ identifier';
      return;
    }
    input.disabled = true;
    hint.textContent = 'Checking…';
    try {
      const plan = await renameAt(doc, line - 1, start - 1, oldName, newName, {}, false);
      close();
      ed.focus();
      if (!plan) return;
      if (!preview && plan.confidence === 'safe') await applyPlan(plan);
      else await previewPlan(plan);
    } catch (e) {
      close();
      ed.focus();
      notify({
        message: 'Rename failed',
        detail: e instanceof Error ? e.message : String(e),
        severity: 'warning',
        source: 'Refactoring',
      });
    }
  };

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit(e.shiftKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
      ed.focus();
    }
  });
  input.addEventListener('input', () => {
    node.classList.remove('invalid');
    hint.textContent = 'Enter to rename, Shift+Enter to preview';
  });
  input.addEventListener('blur', () => {
    // Clicking elsewhere cancels, as in other editors.
    setTimeout(() => {
      if (!input.disabled && document.activeElement !== input) close();
    }, 0);
  });
  // Monaco attaches the widget on its next render: focus once it is there.
  let tries = 0;
  const focus = () => {
    if (closed) return;
    if (input.isConnected) {
      input.focus();
      input.select();
      if (document.activeElement === input) return;
    }
    if (++tries < 30) requestAnimationFrame(focus);
  };
  requestAnimationFrame(focus);
}
