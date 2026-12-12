/**
 * One Monaco editor instance shared by all editor tabs. A tab's view attaches
 * the editor's DOM node and swaps in its model + view state, so switching tabs
 * costs a model swap instead of building an editor.
 */
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createEffect, createRoot, createSignal } from 'solid-js';
import { settings } from '../core/settings.ts';
import { type Doc, docForModel } from './documents.ts';
import { loadMonaco } from './monaco.ts';

export interface CursorInfo {
  doc: Doc;
  line: number;
  column: number;
  selectionLength: number;
  lineText: string;
  word?: string;
}

let editor: Monaco.editor.IStandaloneCodeEditor | undefined;
const container = document.createElement('div');
container.className = 'editor-container';
const viewStates = new Map<string, Monaco.editor.ICodeEditorViewState | null>();
const pendingReveal = new Map<string, { line: number; column?: number; endColumn?: number }>();

const [activeDoc, setActiveDoc] = createSignal<Doc | null>(null);
const [cursor, setCursor] = createSignal<CursorInfo | null>(null);

export { activeDoc, cursor };

type CursorListener = (c: CursorInfo) => void;
const cursorListeners = new Set<CursorListener>();
export function onCursor(l: CursorListener): () => void {
  cursorListeners.add(l);
  return () => cursorListeners.delete(l);
}

function options(): Monaco.editor.IEditorOptions & Monaco.editor.IGlobalEditorOptions {
  const reduced = document.documentElement.dataset.reducedMotion === 'true';
  return {
    fontFamily: settings.get<string>('editor.fontFamily'),
    fontSize: settings.get<number>('editor.fontSize'),
    fontLigatures: settings.get<boolean>('editor.fontLigatures'),
    minimap: { enabled: settings.get<boolean>('editor.minimap'), renderCharacters: false, showSlider: 'mouseover' },
    wordWrap: settings.get<'off' | 'on' | 'bounded'>('editor.wordWrap'),
    tabSize: settings.get<number>('editor.tabSize'),
    renderWhitespace: settings.get<'none' | 'boundary' | 'selection' | 'all'>('editor.renderWhitespace'),
    smoothScrolling: !reduced,
    // 'explicit': animate clicks/arrow moves, never typing (typing animation costs frames; ADR-008).
    cursorSmoothCaretAnimation: reduced ? 'off' : 'explicit',
    cursorBlinking: 'phase',
    padding: { top: 8 },
    scrollBeyondLastLine: false,
    fixedOverflowWidgets: true,
    // Menus in a shadow root (the light bulb's) do not see the theme's colour
    // variables (--vscode-menu-*): they came out transparent with black text.
    useShadowDOM: false,
    // Opcode's own (ui/EditorMenu.tsx): submenus and the real shortcuts.
    contextmenu: false,
    automaticLayout: false,
    renderLineHighlight: 'all',
    // Breakpoints and the execution arrow (M4).
    glyphMargin: true,
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: 'active', indentation: true },
    stickyScroll: { enabled: true },
    'semanticHighlighting.enabled': true,
  };
}

async function ensureEditor(): Promise<Monaco.editor.IStandaloneCodeEditor> {
  if (editor) return editor;
  const m = await loadMonaco();
  editor ??= m.editor.create(container, { ...options(), model: null, theme: 'opcode' });
  const ed = editor;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const emitCursor = () => {
    const model = ed.getModel();
    const pos = ed.getPosition();
    const doc = model ? docForModel(model) : undefined;
    if (!model || !pos || !doc) return;
    const sel = ed.getSelection();
    const info: CursorInfo = {
      doc,
      line: pos.lineNumber,
      column: pos.column,
      selectionLength: sel ? model.getValueLengthInRange(sel) : 0,
      lineText: model.getLineContent(pos.lineNumber),
      word: model.getWordAtPosition(pos)?.word,
    };
    setCursor(info);
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const l of cursorListeners) l(info);
    }, 80);
  };
  ed.onDidChangeCursorPosition(emitCursor);
  ed.onDidChangeCursorSelection(emitCursor);
  ed.onDidChangeModel(emitCursor);
  createRoot(() => {
    createEffect(() => ed.updateOptions(options()));
  });
  new ResizeObserver(() => ed.layout()).observe(container);
  for (const l of createdListeners) l(ed);
  createdListeners.clear();
  return ed;
}

type EditorListener = (ed: Monaco.editor.IStandaloneCodeEditor) => void;
const createdListeners = new Set<EditorListener>();
/** Called once the shared editor exists (immediately if it does). */
export function onEditorCreated(l: EditorListener): void {
  if (editor) l(editor);
  else createdListeners.add(l);
}

export function editorIfCreated(): Monaco.editor.IStandaloneCodeEditor | undefined {
  return editor;
}

export async function attach(host: HTMLElement, doc: Doc): Promise<void> {
  const ed = await ensureEditor();
  const current = ed.getModel();
  if (current && current !== doc.model) {
    const prev = docForModel(current);
    if (prev) viewStates.set(prev.path, ed.saveViewState());
  }
  host.appendChild(container);
  if (current !== doc.model) {
    ed.setModel(doc.model);
    const vs = viewStates.get(doc.path);
    if (vs) ed.restoreViewState(vs);
  }
  setActiveDoc(doc);
  ed.layout();
  const r = pendingReveal.get(doc.path);
  if (r) {
    pendingReveal.delete(doc.path);
    revealIn(ed, r.line, r.column, r.endColumn);
  }
  ed.focus();
}

export function detach(host: HTMLElement, doc: Doc): void {
  if (container.parentElement !== host || !editor) return;
  if (editor.getModel() === doc.model) viewStates.set(doc.path, editor.saveViewState());
  host.removeChild(container);
  if (activeDoc() === doc) setActiveDoc(null);
}

export function forgetViewState(path: string): void {
  viewStates.delete(path);
}

function revealIn(ed: Monaco.editor.IStandaloneCodeEditor, line: number, column = 1, endColumn?: number): void {
  const range = { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: endColumn ?? column };
  ed.setSelection(range);
  ed.revealRangeInCenterIfOutsideViewport(range);
  // Going to a place means working there (also when the file was active).
  ed.focus();
}

/** Select a range once the document's editor is attached (or now, if it is). */
export function revealWhenShown(path: string, line: number, column?: number, endColumn?: number): void {
  const ed = editor;
  if (ed && activeDoc()?.path === path) revealIn(ed, line, column, endColumn);
  else pendingReveal.set(path, { line, column, endColumn });
}
