/** Debugging in the editor: breakpoints in the gutter (C, C++, NASM, GAS
 * alike), the execution line, frame lines, and hover evaluation while
 * stopped (registers in assembly files). */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createEffect, createRoot, on } from 'solid-js';
import { allDocs, type Doc, docForModel, getDoc, onDocOpened } from '../editor/documents.ts';
import { onEditorCreated } from '../editor/editorHost.ts';
import { loadMonaco } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { breakpoints, fileBreakpoints, onBreakpointsChanged, toggleBreakpoint } from './breakpoints.ts';
import { debug, evaluate, isStopped, stopTick } from './session.ts';

const decorationIds = new Map<string, string[]>();

const REGISTER =
  /^(r[a-ds]x|r[sd]i|r[sb]p|r(?:8|9|1[0-5])[dwb]?|e[a-ds]x|e[sd]i|e[sb]p|[a-d][xlh]|[sd]il?|[sb]pl?|rip|eip|eflags|rflags|[xyz]mm\d{1,2}|st\d|mm\d|k[0-7]|[cdefgs]s)$/i;

function same(a: string | undefined, b: string): boolean {
  return !!a && a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
}

function decorate(doc: Doc): void {
  const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
  for (const b of fileBreakpoints(doc.path)) {
    const cls = !b.enabled
      ? 'dbg-bp-disabled'
      : b.verified === false
        ? 'dbg-bp-unverified'
        : b.logMessage
          ? 'dbg-bp-log'
          : b.condition || b.hitCondition
            ? 'dbg-bp-conditional'
            : 'dbg-bp';
    const hover = [
      b.message ?? (b.verified === false ? tr('Breakpoint (not bound to code)') : tr('Breakpoint')),
      b.condition ? `Condition: ${b.condition}` : '',
      b.hitCondition ? tr('Hit count: {0}', b.hitCondition) : '',
      b.logMessage ? `Log: ${b.logMessage}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    decorations.push({
      range: { startLineNumber: b.line, startColumn: 1, endLineNumber: b.line, endColumn: 1 },
      options: { glyphMarginClassName: `dbg-glyph ${cls}`, glyphMarginHoverMessage: { value: hover }, stickiness: 1 },
    });
  }
  if (debug.framesReady && isStopped()) {
    debug.frames.forEach((f, i) => {
      if (!same(f.source?.path, doc.path) || f.line <= 0) return;
      const top = i === 0;
      const selected = i === debug.frameIndex;
      if (!top && !selected) return;
      decorations.push({
        range: { startLineNumber: f.line, startColumn: 1, endLineNumber: f.line, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: top ? 'dbg-current-line' : 'dbg-frame-line',
          glyphMarginClassName: `dbg-glyph ${top ? 'dbg-current' : 'dbg-frame'}`,
          stickiness: 1,
          zIndex: 10,
        },
      });
    });
  }
  const old = decorationIds.get(doc.path) ?? [];
  if (doc.model.isDisposed()) return;
  decorationIds.set(doc.path, doc.model.deltaDecorations(old, decorations));
}

function decorateAll(): void {
  for (const d of allDocs()) decorate(d);
}

export function initDebugEditor(): void {
  onDocOpened(decorate);
  onBreakpointsChanged((path) => {
    if (!path) return decorateAll();
    const d = getDoc(path);
    if (d) decorate(d);
  });
  createRoot(() => {
    createEffect(on([stopTick, () => debug.status, () => JSON.stringify(breakpoints.files)], () => decorateAll()));
  });
  onEditorCreated((ed) => {
    ed.onMouseDown((e) => {
      const m = ed.getModel();
      const line = e.target.position?.lineNumber;
      if (!m || !line) return;
      // 2 = GUTTER_GLYPH_MARGIN, 3 = GUTTER_LINE_NUMBERS (Monaco MouseTargetType)
      if (e.target.type !== 2 && !(e.target.type === 3 && e.event.leftButton && e.event.altKey)) return;
      const doc = docForModel(m);
      if (doc) toggleBreakpoint(doc.path, line);
    });
  });
  void loadMonaco().then((m) => {
    m.languages.registerHoverProvider(['c', 'cpp', 'nasm', 'gas'], {
      provideHover: async (model, position) => {
        if (!isStopped()) return null;
        const word = model.getWordAtPosition(position);
        if (!word) return null;
        const lang = model.getLanguageId();
        let expr = word.word.replace(/^%/, '');
        if ((lang === 'nasm' || lang === 'gas') && REGISTER.test(expr)) expr = `$${expr.toLowerCase()}`;
        else if (lang === 'nasm' || lang === 'gas') return null; // labels and mnemonics: asm-docs answers
        try {
          const r = await evaluate(expr, 'hover');
          if (!r.result) return null;
          return {
            range: new m.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
            contents: [{ value: `\`${expr}\` = \`${r.result}\`${r.type ? ` *(${r.type})*` : ''}` }],
          };
        } catch {
          return null;
        }
      },
    });
  });
}
