/**
 * Refactoring commands and their editor integration: the Refactor list
 * (Ctrl+Shift+R), the light bulb / Ctrl+. (Monaco code actions), Rename (F2),
 * and Ctrl+Z on a refactored file. The editor's context menu is in
 * workbench/editorMenu.ts. Every path ends in the Refactoring Preview
 * (ADR-015 §8).
 */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { run, type UiCommand } from '../core/commands.ts';
import { formatKey } from '../core/keybindings.ts';
import { notify } from '../core/notifications.ts';
import { docForModel, isDirty } from '../editor/documents.ts';
import { activeDoc, editorIfCreated, onEditorCreated } from '../editor/editorHost.ts';
import { loadMonaco } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import type { LspRange } from '../lsp/client.ts';
import { keyFor } from '../workbench/keys.ts';
import { layoutActions } from '../workbench/layoutStore.ts';
import { plainLabel } from '../workbench/menus.ts';
import { showInputBox, showQuickPick } from '../workbench/palette.ts';
import { relativePath, workspace } from '../workspace/workspace.ts';
import { refactorApi } from './api.ts';
import { isFileLevel, refactoringsFor } from './available.ts';
import type { ClassMode } from './classes.ts';
import { literalAt } from './constant.ts';
import { cursorContext } from './context.ts';
import { startInlineRename } from './inlineRename.ts';
import { suggestVariableName } from './names.ts';
import {
  applyPreview,
  cancelPreview,
  canRename,
  changeSignatureAt,
  classRefactoringAt,
  codeActionsAt,
  constPointersAt,
  convertAt,
  convertMacroAt,
  createMatchingFor,
  deleteAt,
  encapsulateFieldAt,
  extractAt,
  inlineAt,
  introduceConstantAt,
  introduceParameterObjectAt,
  type LspCodeAction,
  makeFileLocal,
  moveDefinitionAt,
  moveToFileAt,
  moveToNamespaceAt,
  opaqueStructAt,
  PREVIEW_PANEL,
  qualifyAt,
  renameAt,
  renameFileTo,
  runCodeAction,
  smartUndo,
  undoRefactoring,
} from './refactor.ts';

const RUN_ACTION = 'opcode.refactor.runCodeAction';
const RUN_COMMAND = 'opcode.refactor.runCommand';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function fail(e: unknown): void {
  notify({ message: tr('Refactoring failed'), detail: message(e), severity: 'warning', source: tr('Refactoring') });
}

function lspRange(r: Monaco.IRange): LspRange {
  return {
    start: { line: r.startLineNumber - 1, character: r.startColumn - 1 },
    end: { line: r.endLineNumber - 1, character: r.endColumn - 1 },
  };
}

/** The active editor's document and selection (or cursor). */
function here(): { doc: NonNullable<ReturnType<typeof activeDoc>>; ed: Monaco.editor.ICodeEditor } | undefined {
  const doc = activeDoc();
  const ed = editorIfCreated();
  if (!doc || !ed || ed.getModel() !== doc.model) return undefined;
  return { doc, ed };
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

async function rename(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos ? h.doc.model.getWordAtPosition(pos) : null;
  if (!pos || !word) {
    notify({ message: tr('Place the cursor on a name to rename it'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  if (!canRename(h.doc)) {
    notify({
      message: tr('No language server can rename symbols in this file'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  const newName = await showInputBox({
    prompt: tr("Rename '{0}' to (Enter shows the preview)", word.word),
    value: word.word,
    validate: (v) => (IDENTIFIER.test(v) ? null : tr('Enter a C/C++ identifier')),
  });
  if (!newName || newName === word.word) return;
  try {
    await renameAt(h.doc, pos.lineNumber - 1, word.startColumn - 1, word.word, newName);
  } catch (e) {
    fail(e);
  }
}

/** Extract the selected expression to a variable, or (with `fn`) the
 * selected statements to a function. */
async function extract(fn: boolean): Promise<void> {
  const h = here();
  if (!h) return;
  const sel = h.ed.getSelection();
  if (!sel || sel.isEmpty()) {
    notify({
      message: fn ? tr('Select the statements to extract') : tr('Select an expression to extract'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  const name = await showInputBox({
    prompt: fn ? tr('Name of the new function') : tr('Name of the new variable'),
    value: fn ? 'extracted' : suggestVariableName(h.doc.model.getValueInRange(sel)),
    validate: (v) => (IDENTIFIER.test(v) ? null : tr('Enter a C/C++ identifier')),
  });
  if (!name) return;
  const range = {
    start: { line: sel.startLineNumber - 1, character: sel.startColumn - 1 },
    end: { line: sel.endLineNumber - 1, character: sel.endColumn - 1 },
  };
  try {
    await extractAt(h.doc, range, name, fn);
  } catch (e) {
    fail(e);
  }
}

/** Safe delete of the symbol at the cursor: blocked while anything uses it. */
async function safeDelete(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos ? h.doc.model.getWordAtPosition(pos) : null;
  if (!pos || !word || !IDENTIFIER.test(word.word)) {
    notify({ message: tr('Place the cursor on a name to delete it'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  try {
    await deleteAt(h.doc, pos.lineNumber - 1, word.startColumn - 1, word.word);
  } catch (e) {
    fail(e);
  }
}

/** Inline the local variable or type alias at the cursor: every use, or
 * (`all` false, variables) only the use at the cursor. */
async function inline(all: boolean): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos ? h.doc.model.getWordAtPosition(pos) : null;
  if (!pos || !word || !IDENTIFIER.test(word.word)) {
    notify({
      message: tr('Place the cursor on a variable or type alias to inline it'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  try {
    await inlineAt(h.doc, { line: pos.lineNumber - 1, character: word.startColumn - 1 }, word.word, all);
  } catch (e) {
    fail(e);
  }
}

/** Move the definition around the cursor to the matching source or header. */
async function moveDefinition(to: 'source' | 'header'): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  if (!pos) return;
  try {
    await moveDefinitionAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, to);
  } catch (e) {
    fail(e);
  }
}

/** Move the function or class at the cursor to another header, asked for
 * relative to the folder; `<name>.h` next to the file is proposed. */
async function moveToFile(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const model = h.ed.getModel();
  if (!pos || !model) return;
  const word = model.getWordAtPosition(pos)?.word ?? 'moved';
  const root = workspace()?.root;
  const dir = relativePath(h.doc.path)
    .replace(/\\/g, '/')
    .replace(/[^/]*$/, '');
  const input = await showInputBox({
    prompt: root
      ? tr('Header to move it to, relative to the folder (created when missing)')
      : tr('Header to move it to'),
    value: `${dir}${word.toLowerCase()}.h`,
    validate: (v) =>
      /^[^<>"|?*]+\.(h|hh|hpp|hxx)$/i.test(v.trim()) ? null : tr('Enter a header path, like src/shape.h'),
  });
  const next = input?.trim();
  if (!next) return;
  const to = root && !/^[A-Za-z]:/.test(next) ? `${root.replace(/[\\/]+$/, '')}\\${next.replace(/\//g, '\\')}` : next;
  try {
    await moveToFileAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, to);
  } catch (e) {
    fail(e);
  }
}

/** Move the function or class declared at the cursor to a namespace. */
async function moveToNamespace(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const model = h.ed.getModel();
  if (!pos || !model) return;
  const word = model.getWordAtPosition(pos)?.word;
  if (!word) {
    notify({
      message: tr('Place the cursor on the name of a function or class'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  const input = await showInputBox({
    prompt: tr("Namespace to move '{0}' to, like geo::detail", word),
    value: '',
    validate: (v) =>
      /^(::)?[A-Za-z_]\w*(::[A-Za-z_]\w*)*$/.test(v.trim()) ? null : tr('Enter a namespace name, like geo::detail'),
  });
  const ns = input?.trim();
  if (!ns) return;
  try {
    await moveToNamespaceAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, word, ns);
  } catch (e) {
    fail(e);
  }
}

/** Change the signature of the function at the cursor (ADR-023), put some
 * of its parameters into a struct, or make it static or const (ADR-024). */
async function changeSignature(
  how: 'dialog' | 'object' | 'static' | 'const' | 'free' | 'member' | 'constPointers' = 'dialog',
): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const model = h.ed.getModel();
  if (!pos || !model) return;
  const word = model.getWordAtPosition(pos)?.word;
  if (!word) {
    notify({ message: tr('Place the cursor on the name of a function'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  try {
    const at = { line: pos.lineNumber - 1, character: pos.column - 1 };
    if (how === 'object') await introduceParameterObjectAt(h.doc, at, word);
    else if (how === 'static' || how === 'const') await qualifyAt(h.doc, at, word, how);
    else if (how === 'free' || how === 'member') await convertAt(h.doc, at, word, how);
    else if (how === 'constPointers') await constPointersAt(h.doc, at, word);
    else await changeSignatureAt(h.doc, at, word);
  } catch (e) {
    fail(e);
  }
}

/** Encapsulate the data member at the cursor (ADR-024). */
async function encapsulateField(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const model = h.ed.getModel();
  if (!pos || !model) return;
  const word = model.getWordAtPosition(pos)?.word;
  if (!word) {
    notify({
      message: tr('Place the cursor on the name of a data member'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  try {
    await encapsulateFieldAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, word);
  } catch (e) {
    fail(e);
  }
}

/** Move the struct under the cursor out of its header (ADR-025). */
async function opaqueStruct(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos && h.ed.getModel()?.getWordAtPosition(pos)?.word;
  if (!pos || !word) {
    notify({ message: tr('Place the cursor on a struct in a header'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  try {
    await opaqueStructAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, word);
  } catch (e) {
    fail(e);
  }
}

/** Convert the macro under the cursor (ADR-025). */
async function convertMacro(to: 'constant' | 'function'): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos && h.ed.getModel()?.getWordAtPosition(pos)?.word;
  if (!pos || !word) {
    notify({ message: tr('Place the cursor on the name of a macro'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  try {
    await convertMacroAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, word, to);
  } catch (e) {
    fail(e);
  }
}

/** Replace the literal at the cursor with a named constant (ADR-025). */
async function introduceConstant(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const line = pos && h.ed.getModel()?.getLineContent(pos.lineNumber);
  const literal = pos && line !== undefined && line !== null ? literalAt(line, pos.column - 1) : null;
  if (!pos || !literal) {
    notify({
      message: tr('Place the cursor on a number, a character or a string'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  try {
    await introduceConstantAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, literal);
  } catch (e) {
    fail(e);
  }
}

/** A class refactoring (ADR-024) of the class at the cursor. */
async function classRefactoring(mode: ClassMode): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos && h.ed.getModel()?.getWordAtPosition(pos)?.word;
  if (!pos || !word) {
    notify({
      message: tr('Place the cursor on a class or one of its members'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  try {
    await classRefactoringAt(h.doc, { line: pos.lineNumber - 1, character: pos.column - 1 }, word, mode);
  } catch (e) {
    fail(e);
  }
}

/** Create the matching source or header of the active file. */
async function createMatching(): Promise<void> {
  const h = here();
  if (!h) return;
  try {
    await createMatchingFor(h.doc);
  } catch (e) {
    fail(e);
  }
}

/** Rename or move the active file: its includes and CMake lists follow. */
async function renameFile(): Promise<void> {
  const doc = activeDoc();
  if (!doc) {
    notify({ message: tr('Open the file to rename or move'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  if (isDirty(doc.path)) {
    notify({ message: tr('Save the file before renaming it'), severity: 'warning', source: tr('Refactoring') });
    return;
  }
  const root = workspace()?.root;
  const rel = relativePath(doc.path);
  const input = await showInputBox({
    prompt: root ? tr('New path, relative to the folder (another folder moves the file)') : tr('New path of the file'),
    value: rel.replace(/\\/g, '/'),
    validate: (v) =>
      /^[^<>"|?*]+\.[A-Za-z0-9+]+$/.test(v.trim()) ? null : tr('Enter a file path with an extension, like src/shape.h'),
  });
  const next = input?.trim();
  if (!next || next.replace(/\//g, '\\') === rel) return;
  const to = root && !/^[A-Za-z]:/.test(next) ? `${root.replace(/[\\/]+$/, '')}\\${next.replace(/\//g, '\\')}` : next;
  try {
    if (!(await renameFileTo(doc.path, to)))
      notify({
        message: tr('Renaming a file with its includes needs the refactoring engine'),
        detail: tr('Use File > Rename to rename it only.'),
        severity: 'info',
        source: tr('Refactoring'),
      });
  } catch (e) {
    fail(e);
  }
}

/** F2: rename in place (refactoring spec §5). */
async function inlineRename(): Promise<void> {
  const h = here();
  if (!h) return;
  const pos = h.ed.getPosition();
  const word = pos ? h.doc.model.getWordAtPosition(pos) : null;
  if (!pos || !word) {
    notify({ message: tr('Place the cursor on a name to rename it'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  if (!canRename(h.doc)) {
    notify({
      message: tr('No language server can rename symbols in this file'),
      severity: 'info',
      source: tr('Refactoring'),
    });
    return;
  }
  startInlineRename(await loadMonaco(), h.ed, h.doc, word, pos);
}

/** The Refactor list: everything that applies at the cursor. Fixes come
 * first, then Rename, the engine's refactorings and clangd's. */
async function quickActions(): Promise<void> {
  const h = here();
  if (!h) {
    notify({ message: tr('Open a source file to refactor it'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  const sel = h.ed.getSelection();
  if (!sel) return;
  let actions: LspCodeAction[];
  let groups: ReturnType<typeof refactoringsFor>;
  try {
    const [a, context] = await Promise.all([codeActionsAt(h.doc, lspRange(sel)), cursorContext(h.doc, sel)]);
    actions = a;
    groups = refactoringsFor(context);
  } catch (e) {
    return fail(e);
  }
  type Item = { id: string; label: string; description?: string; value: LspCodeAction | string };
  const isFix = (a: LspCodeAction) => !!a.kind?.startsWith('quickfix');
  const action = (description: string) => (a: LspCodeAction) => ({
    id: `clangd:${a.title}`,
    label: a.title,
    description,
    value: a,
  });
  const command = (id: string, label: string, key?: string): Item => {
    const k = keyFor(id) ?? key;
    return { id, label, description: k ? formatKey(k) : undefined, value: id };
  };
  const engine = groups.flat().filter((r) => !r.disabled);
  const engineItems = (fileLevel: boolean) =>
    engine.filter((r) => isFileLevel(r) === fileLevel).map((r) => command(r.command, plainLabel(tr(r.label))));
  const items: Item[] = [
    ...actions.filter(isFix).map(action('fix')),
    ...(canRename(h.doc) ? [command('refactor.rename', tr('Rename Symbol…'), 'f2')] : []),
    ...engineItems(false),
    ...actions.filter((a) => !isFix(a)).map(action('clangd')),
    ...engineItems(true),
  ];
  if (!items.length) {
    notify({ message: tr('No refactorings here'), severity: 'info', source: tr('Refactoring') });
    return;
  }
  const picked = await showQuickPick(items, { placeholder: tr('Refactor') });
  if (!picked) return;
  const value = picked.value;
  if (typeof value === 'string') {
    await run(value);
    return;
  }
  try {
    await runCodeAction(h.doc, value);
  } catch (e) {
    fail(e);
  }
}

export const refactorCommands: UiCommand[] = [
  { id: 'refactor.quickActions', title: 'Refactor…', category: 'Refactor', handler: quickActions },
  { id: 'refactor.rename', title: 'Rename Symbol…', category: 'Refactor', handler: rename },
  { id: 'refactor.renameInline', title: 'Rename Symbol in Place', category: 'Refactor', handler: inlineRename },
  { id: 'refactor.renameFile', title: 'Rename or Move File…', category: 'Refactor', handler: renameFile },
  { id: 'refactor.safeDelete', title: 'Safe Delete', category: 'Refactor', handler: safeDelete },
  {
    id: 'refactor.extractVariable',
    title: 'Extract Variable…',
    category: 'Refactor',
    handler: () => extract(false),
  },
  {
    id: 'refactor.constPointerParameters',
    title: 'Add const to Pointer Parameters',
    category: 'Refactor',
    handler: () => changeSignature('constPointers'),
  },
  {
    id: 'refactor.makeFileLocal',
    title: 'Make Definitions File-Local',
    category: 'Refactor',
    handler: async () => {
      const h = here();
      if (!h) return;
      try {
        await makeFileLocal(h.doc);
      } catch (e) {
        fail(e);
      }
    },
  },
  {
    id: 'refactor.opaqueStruct',
    title: 'Struct to Opaque Handle…',
    category: 'Refactor',
    handler: () => opaqueStruct(),
  },
  {
    id: 'refactor.macroToConstant',
    title: 'Macro to Constant…',
    category: 'Refactor',
    handler: () => convertMacro('constant'),
  },
  {
    id: 'refactor.macroToFunction',
    title: 'Macro to Function',
    category: 'Refactor',
    handler: () => convertMacro('function'),
  },
  {
    id: 'refactor.introduceConstant',
    title: 'Replace Literal with Constant…',
    category: 'Refactor',
    handler: () => introduceConstant(),
  },
  {
    id: 'refactor.extractFunction',
    title: 'Extract Function…',
    category: 'Refactor',
    handler: () => extract(true),
  },
  { id: 'refactor.inline', title: 'Inline', category: 'Refactor', handler: () => inline(true) },
  {
    id: 'refactor.moveToSource',
    title: 'Move Definition to Source',
    category: 'Refactor',
    handler: () => moveDefinition('source'),
  },
  {
    id: 'refactor.moveToHeader',
    title: 'Move Definition to Header',
    category: 'Refactor',
    handler: () => moveDefinition('header'),
  },
  { id: 'refactor.moveToFile', title: 'Move to File…', category: 'Refactor', handler: () => moveToFile() },
  {
    id: 'refactor.moveToNamespace',
    title: 'Move to Namespace…',
    category: 'Refactor',
    handler: () => moveToNamespace(),
  },
  {
    id: 'refactor.changeSignature',
    title: 'Change Signature…',
    category: 'Refactor',
    handler: () => changeSignature(),
  },
  {
    id: 'refactor.introduceParameterObject',
    title: 'Introduce Parameter Object…',
    category: 'Refactor',
    handler: () => changeSignature('object'),
  },
  { id: 'refactor.makeStatic', title: 'Make Static', category: 'Refactor', handler: () => changeSignature('static') },
  { id: 'refactor.makeConst', title: 'Make Const', category: 'Refactor', handler: () => changeSignature('const') },
  {
    id: 'refactor.toFreeFunction',
    title: 'Convert to Free Function',
    category: 'Refactor',
    handler: () => changeSignature('free'),
  },
  {
    id: 'refactor.encapsulateField',
    title: 'Encapsulate Field…',
    category: 'Refactor',
    handler: () => encapsulateField(),
  },
  {
    id: 'refactor.extractInterface',
    title: 'Extract Interface…',
    category: 'Refactor',
    handler: () => classRefactoring('extractInterface'),
  },
  {
    id: 'refactor.extractSuperclass',
    title: 'Extract Superclass…',
    category: 'Refactor',
    handler: () => classRefactoring('extractSuperclass'),
  },
  {
    id: 'refactor.extractClass',
    title: 'Extract Class…',
    category: 'Refactor',
    handler: () => classRefactoring('extractClass'),
  },
  {
    id: 'refactor.pullMembersUp',
    title: 'Pull Members Up…',
    category: 'Refactor',
    handler: () => classRefactoring('pullUp'),
  },
  {
    id: 'refactor.pushMembersDown',
    title: 'Push Members Down…',
    category: 'Refactor',
    handler: () => classRefactoring('pushDown'),
  },
  {
    id: 'refactor.toMemberFunction',
    title: 'Convert to Member Function',
    category: 'Refactor',
    handler: () => changeSignature('member'),
  },
  {
    id: 'refactor.createMatching',
    title: 'Create Matching Header/Source',
    category: 'Refactor',
    handler: () => createMatching(),
  },
  {
    id: 'refactor.inlineHere',
    title: 'Inline Here Only',
    category: 'Refactor',
    handler: () => inline(false),
  },
  {
    id: 'refactor.undo',
    title: 'Undo Refactoring',
    category: 'Refactor',
    handler: async () => {
      await undoRefactoring(false);
    },
  },
  {
    id: 'refactor.redo',
    title: 'Redo Refactoring',
    category: 'Refactor',
    handler: async () => {
      await undoRefactoring(true);
    },
  },
  {
    id: 'refactor.showPreview',
    title: 'Show Refactoring Preview',
    category: 'Refactor',
    handler: () => layoutActions.reveal(PREVIEW_PANEL),
  },
  { id: 'refactor.applyPreview', title: 'Apply Refactoring', category: 'Refactor', handler: applyPreview },
  { id: 'refactor.cancelPreview', title: 'Cancel Refactoring', category: 'Refactor', handler: cancelPreview },
  {
    id: 'refactor.restartEngine',
    title: 'Restart Refactoring Engine',
    category: 'Refactor',
    handler: async () => {
      const s = await refactorApi.engineStatus();
      if (!s.installed) {
        notify({
          message: tr('The refactoring engine is not installed'),
          detail: tr('clangd refactorings still work; they are not parsed before applying.'),
          severity: 'info',
          source: tr('Refactoring'),
        });
        return;
      }
      await refactorApi.engineRestart();
      notify({ message: tr('The refactoring engine will restart with the next refactoring'), severity: 'info' });
    },
  },
];

/** Light bulb, Ctrl+., F2 and Ctrl+Z in the editor. */
export async function initRefactorEditor(): Promise<void> {
  const m = await loadMonaco();
  m.editor.registerCommand(RUN_ACTION, (_accessor, path: string, action: LspCodeAction) => {
    const doc = activeDoc();
    if (!doc || doc.path !== path) return;
    void runCodeAction(doc, action).catch(fail);
  });
  m.editor.registerCommand(RUN_COMMAND, (_accessor, command: string) => void run(command));
  m.languages.registerCodeActionProvider('*', {
    provideCodeActions: async (model, range, context, token) => {
      const doc = docForModel(model);
      if (!doc) return { actions: [], dispose: () => {} };
      const actions = await codeActionsAt(doc, lspRange(range)).catch(() => []);
      // Nearly every name can be refactored. The bulb would follow the cursor
      // everywhere, so on its own it appears only where clangd has something;
      // asked for (Ctrl+.), the list is always complete.
      const asked = context.trigger === m.languages.CodeActionTriggerType.Invoke;
      const engine =
        asked || actions.length
          ? refactoringsFor(
              await cursorContext(
                doc,
                range instanceof m.Selection ? range : m.Selection.fromRange(range, m.SelectionDirection.LTR),
              ),
            )
              .flat()
              .filter((r) => !r.disabled && !isFileLevel(r))
          : [];
      if (token.isCancellationRequested) return { actions: [], dispose: () => {} };
      return {
        actions: [
          ...actions.map((a) => ({
            title: a.title,
            kind: a.kind ?? 'refactor',
            isPreferred: a.isPreferred,
            command: { id: RUN_ACTION, title: a.title, arguments: [doc.path, a] },
          })),
          ...engine.map((r) => {
            const title = plainLabel(tr(r.label));
            return { title, kind: r.kind, command: { id: RUN_COMMAND, title, arguments: [r.command] } };
          }),
        ],
        dispose: () => {},
      };
    },
  });
  onEditorCreated((ed) => {
    ed.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyZ, () => void smartUndo(ed), 'editorTextFocus && !editorReadonly');
    ed.addCommand(m.KeyCode.F2, () => void run('refactor.renameInline'), 'editorTextFocus');
    ed.addCommand(m.KeyMod.Alt | m.KeyCode.Delete, () => void run('refactor.safeDelete'), 'editorTextFocus');
    ed.addCommand(
      m.KeyMod.CtrlCmd | m.KeyMod.Alt | m.KeyCode.KeyV,
      () => void run('refactor.extractVariable'),
      'editorTextFocus && editorHasSelection',
    );
  });
}
