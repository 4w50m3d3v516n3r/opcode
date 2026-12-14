/**
 * Inline rename (refactoring spec §5): F2 opens an input over the name, and
 * every occurrence in the file follows as you type; a counter shows the uses
 * in other files. Enter applies when the engine rates the plan Safe
 * (otherwise the preview opens), Shift+Enter always opens the preview, Escape
 * restores the file.
 *
 * The live occurrences are a transient edit outside the undo stack
 * (`applyEdits`). It is reverted before the rename is planned or cancelled,
 * so the plan, the undo history and the saved state only ever see the
 * original text.
 */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { notify } from '../core/notifications.ts';
import { type Doc, keepClean, keyOf } from '../editor/documents.ts';
import { mark, tr, trn } from '../i18n/i18n.ts';
import { applyPlan, occurrencesAt, previewPlan, renameAt } from './refactor.ts';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HINT = mark('Enter to rename, Shift+Enter to preview');

let active: { close: () => void } | null = null;

/** The open inline rename, if any. */
export function inlineRenameOpen(): boolean {
  return active !== null;
}

/** An occurrence: 1-based line and start column in the original text. */
interface Spot {
  line: number;
  column: number;
}

export function startInlineRename(
  m: typeof Monaco,
  ed: Monaco.editor.ICodeEditor,
  doc: Doc,
  word: Monaco.editor.IWordAtPosition,
  position: Monaco.Position,
): void {
  active?.close();
  const model = doc.model;
  const oldName = word.word;
  const cursor: Spot = { line: position.lineNumber, column: word.startColumn };
  let spots: Spot[] = [cursor];
  /** The name the file shows now. */
  let shown = oldName;
  const wasClean = doc.savedVersion === model.getAlternativeVersionId();

  /** Where `spot` starts while the file shows a name of length `len`. */
  const at = (spot: Spot, len: number) => {
    const before = spots.filter((s) => s.line === spot.line && s.column < spot.column).length;
    return spot.column + before * (len - oldName.length);
  };
  const range = (spot: Spot, len: number) => {
    const c = at(spot, len);
    return new m.Range(spot.line, c, spot.line, c + len);
  };

  const node = document.createElement('div');
  node.className = 'rf-inline-rename';
  const input = document.createElement('input');
  input.className = 'rf-inline-input';
  input.value = oldName;
  input.spellcheck = false;
  input.setAttribute('aria-label', tr("Rename '{0}'", oldName));
  const count = document.createElement('div');
  count.className = 'rf-inline-count';
  count.textContent = 'Finding uses…';
  const hint = document.createElement('div');
  hint.className = 'rf-inline-hint';
  hint.textContent = tr(HINT);
  node.append(input, count, hint);

  const widget: Monaco.editor.IContentWidget = {
    allowEditorOverflow: true,
    getId: () => 'opcode.inlineRename',
    getDomNode: () => node,
    getPosition: () => ({
      position: { lineNumber: cursor.line, column: at(cursor, shown.length) },
      preference: [m.editor.ContentWidgetPositionPreference.ABOVE, m.editor.ContentWidgetPositionPreference.BELOW],
    }),
  };
  ed.addContentWidget(widget);
  const decorations = ed.createDecorationsCollection();
  const decorate = () =>
    decorations.set(
      spots.map((s) => ({ range: range(s, shown.length), options: { className: 'rf-rename-occurrence' } })),
    );
  decorate();

  /** Show `name` at every occurrence in the file. */
  const show = (name: string) => {
    if (name === shown) return;
    model.applyEdits(spots.map((s) => ({ range: range(s, shown.length), text: name })));
    shown = name;
    decorate();
    ed.layoutContentWidget(widget);
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    show(oldName);
    keepClean(doc, wasClean);
    decorations.clear();
    ed.removeContentWidget(widget);
    if (active?.close === close) active = null;
  };
  active = { close };

  void occurrencesAt(doc, cursor.line - 1, cursor.column - 1).then(({ ranges, files }) => {
    if (closed) return;
    // Back to the original text to place the occurrences, then show the
    // typed name again at all of them.
    const typed = shown;
    show(oldName);
    const isName = (s: Spot) =>
      model.getValueInRange(new m.Range(s.line, s.column, s.line, s.column + oldName.length)) === oldName;
    const found = ranges
      .filter((r) => r.start.line === r.end.line && r.end.character - r.start.character === oldName.length)
      .map((r) => ({ line: r.start.line + 1, column: r.start.character + 1 }))
      .filter((s) => !(s.line === cursor.line && s.column === cursor.column) && isName(s));
    spots = [cursor, ...found].sort((a, b) => a.line - b.line || a.column - b.column);
    show(typed);
    decorate();

    const otherFiles = [...files.keys()].filter((k) => k !== keyOf(doc.path));
    const elsewhere = otherFiles.reduce((n, k) => n + (files.get(k) ?? 0), 0);
    count.textContent =
      `${spots.length} in this file` +
      (otherFiles.length
        ? ` · ${trn(otherFiles.length, '{1} in {0} other file', '{1} in {0} other files', elsewhere)}`
        : '');
    count.dataset.files = String(otherFiles.length);
  });

  const commit = async (preview: boolean) => {
    const newName = input.value.trim();
    if (newName === oldName) {
      close();
      ed.focus();
      return;
    }
    if (!IDENTIFIER.test(newName)) {
      node.classList.add('invalid');
      hint.textContent = 'Enter a C/C++ identifier';
      return;
    }
    input.disabled = true;
    hint.textContent = 'Checking…';
    // The rename is planned on the original text.
    show(oldName);
    keepClean(doc, wasClean);
    try {
      const plan = await renameAt(doc, cursor.line - 1, cursor.column - 1, oldName, newName, {}, false);
      close();
      ed.focus();
      if (!plan) return;
      if (!preview && plan.confidence === 'safe') await applyPlan(plan);
      else await previewPlan(plan);
    } catch (e) {
      close();
      ed.focus();
      notify({
        message: tr('Rename failed'),
        detail: e instanceof Error ? e.message : String(e),
        severity: 'warning',
        source: tr('Refactoring'),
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
    if (input.disabled) return;
    node.classList.remove('invalid');
    hint.textContent = tr(HINT);
    const name = input.value.trim();
    // Only a valid identifier is shown in the file (never an empty name).
    show(IDENTIFIER.test(name) ? name : oldName);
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
