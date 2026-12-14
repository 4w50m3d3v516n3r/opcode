/** Monaco providers backed by the running language servers for a language. */

import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { ipc } from '../core/ipc.ts';
import { notify } from '../core/notifications.ts';
import { settings } from '../core/settings.ts';
import { docForModel, getDoc, openDocument } from '../editor/documents.ts';
import type { MonacoApi } from '../editor/monaco.ts';
import { tr } from '../i18n/i18n.ts';
import { openFile } from '../workspace/workspace.ts';
import type { LspClient, LspPosition, LspRange } from './client.ts';
import { lspFileUri, pathFromUri, serversFor } from './manager.ts';

type Markup = string | { kind?: string; language?: string; value: string };

const registered = new Set<string>();
let openerRegistered = false;

const pos = (p: Monaco.Position): LspPosition => ({ line: p.lineNumber - 1, character: p.column - 1 });
const range = (r: LspRange): Monaco.IRange => ({
  startLineNumber: r.start.line + 1,
  startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1,
  endColumn: r.end.character + 1,
});

function markdown(m: Markup | Markup[] | undefined): Monaco.IMarkdownString[] {
  if (!m) return [];
  const list = Array.isArray(m) ? m : [m];
  return list.map((x) => {
    if (typeof x === 'string') return { value: x };
    if (x.language) return { value: `\`\`\`${x.language}\n${x.value}\n\`\`\`` };
    return { value: x.kind === 'plaintext' ? x.value.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&') : x.value };
  });
}

function docParams(model: Monaco.editor.ITextModel, p: Monaco.Position) {
  const doc = docForModel(model);
  return { textDocument: { uri: doc ? lspFileUri(doc.path) : model.uri.toString() }, position: pos(p) };
}

function has(c: LspClient, cap: string): boolean {
  return !!c.capabilities[cap] && !c.disabled.has(cap);
}

async function first<T>(
  model: Monaco.editor.ITextModel,
  cap: string,
  fn: (c: LspClient) => Promise<T | null>,
): Promise<T | null> {
  for (const c of serversFor(model.getLanguageId())) {
    if (!has(c, cap)) continue;
    try {
      const r = await fn(c);
      if (r) return r;
    } catch (e) {
      c.log(String(e), 'warn');
    }
  }
  return null;
}

type LocationLike =
  | { uri: string; range: LspRange }
  | { targetUri: string; targetSelectionRange: LspRange; targetRange: LspRange };

function locations(m: MonacoApi, r: LocationLike | LocationLike[] | null): Monaco.languages.Location[] {
  if (!r) return [];
  return (Array.isArray(r) ? r : [r]).map((l) =>
    'targetUri' in l
      ? { uri: m.Uri.file(pathFromUri(l.targetUri)), range: range(l.targetSelectionRange ?? l.targetRange) }
      : { uri: m.Uri.file(pathFromUri(l.uri)), range: range(l.range) },
  );
}

const KIND_MAP: Record<number, keyof typeof Monaco.languages.CompletionItemKind> = {
  1: 'Text',
  2: 'Method',
  3: 'Function',
  4: 'Constructor',
  5: 'Field',
  6: 'Variable',
  7: 'Class',
  8: 'Interface',
  9: 'Module',
  10: 'Property',
  11: 'Unit',
  12: 'Value',
  13: 'Enum',
  14: 'Keyword',
  15: 'Snippet',
  16: 'Color',
  17: 'File',
  18: 'Reference',
  19: 'Folder',
  20: 'EnumMember',
  21: 'Constant',
  22: 'Struct',
  23: 'Event',
  24: 'Operator',
  25: 'TypeParameter',
};

interface LspTextEdit {
  range: LspRange;
  newText: string;
}

/** Apply an LSP WorkspaceEdit, opening documents that are not open yet. */
export async function applyWorkspaceEdit(edit: {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: { textDocument: { uri: string }; edits: LspTextEdit[] }[];
}): Promise<void> {
  const byUri: [string, LspTextEdit[]][] = [
    ...Object.entries(edit.changes ?? {}),
    ...(edit.documentChanges ?? [])
      .filter((d) => d.textDocument)
      .map((d) => [d.textDocument.uri, d.edits] as [string, LspTextEdit[]]),
  ];
  for (const [uri, edits] of byUri) {
    const doc = getDoc(pathFromUri(uri)) ?? (await openDocument(pathFromUri(uri)));
    doc.model.pushEditOperations(
      [],
      edits.map((e) => ({ range: range(e.range), text: e.newText })),
      () => null,
    );
  }
}

export function registerLspProviders(m: MonacoApi, languages: string[]): void {
  if (!openerRegistered) {
    openerRegistered = true;
    // Go-to-definition into another file opens it in a tab.
    m.editor.registerEditorOpener({
      openCodeEditor(_source, resource, selectionOrPosition) {
        const sel = selectionOrPosition as Monaco.IRange | Monaco.IPosition | undefined;
        const line = sel ? ('startLineNumber' in sel ? sel.startLineNumber : sel.lineNumber) : 1;
        const column = sel ? ('startColumn' in sel ? sel.startColumn : sel.column) : 1;
        void openFile(resource.fsPath, { line, column });
        return true;
      },
    });
  }
  for (const lang of languages) {
    if (registered.has(lang)) continue;
    registered.add(lang);

    m.languages.registerHoverProvider(lang, {
      provideHover: (model, p, token) =>
        first(model, 'hoverProvider', async (c) => {
          const r = await c.requestCancellable<{ contents: Markup | Markup[]; range?: LspRange } | null>(
            'textDocument/hover',
            docParams(model, p),
            token,
          );
          return r ? { contents: markdown(r.contents), range: r.range ? range(r.range) : undefined } : null;
        }),
    });

    m.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['.', '>', ':', '"', '<', '/', '#', '%'],
      provideCompletionItems: async (model, p, context, token) => {
        const word = model.getWordUntilPosition(p);
        const defaultRange = {
          startLineNumber: p.lineNumber,
          endLineNumber: p.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        const res = await first(model, 'completionProvider', (c) =>
          c.requestCancellable<{ items: unknown[]; isIncomplete?: boolean } | unknown[] | null>(
            'textDocument/completion',
            {
              ...docParams(model, p),
              context: { triggerKind: context.triggerKind + 1, triggerCharacter: context.triggerCharacter },
            },
            token,
          ),
        );
        if (!res) return { suggestions: [] };
        const items = (Array.isArray(res) ? res : res.items) as {
          label: string;
          kind?: number;
          detail?: string;
          documentation?: Markup;
          insertText?: string;
          insertTextFormat?: number;
          textEdit?: LspTextEdit;
          sortText?: string;
          filterText?: string;
          labelDetails?: { detail?: string; description?: string };
        }[];
        return {
          incomplete: !Array.isArray(res) && !!res.isIncomplete,
          suggestions: items.map((it) => ({
            label: {
              label: it.label.trim(),
              detail: it.labelDetails?.detail,
              description: it.labelDetails?.description,
            },
            kind: m.languages.CompletionItemKind[KIND_MAP[it.kind ?? 1] ?? 'Text'],
            detail: it.detail,
            documentation: markdown(it.documentation)[0],
            insertText: it.textEdit?.newText ?? it.insertText ?? it.label.trim(),
            insertTextRules:
              it.insertTextFormat === 2 ? m.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range: it.textEdit ? range(it.textEdit.range) : defaultRange,
            sortText: it.sortText,
            filterText: it.filterText,
          })),
        };
      },
    });

    m.languages.registerSignatureHelpProvider(lang, {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [')'],
      provideSignatureHelp: async (model, p, token) => {
        const r = await first(model, 'signatureHelpProvider', (c) =>
          c.requestCancellable<{
            signatures: {
              label: string;
              documentation?: Markup;
              parameters?: { label: string | [number, number]; documentation?: Markup }[];
            }[];
            activeSignature?: number;
            activeParameter?: number;
          } | null>('textDocument/signatureHelp', docParams(model, p), token),
        );
        if (!r?.signatures.length) return null;
        return {
          value: {
            signatures: r.signatures.map((s) => ({
              label: s.label,
              documentation: markdown(s.documentation)[0],
              parameters: (s.parameters ?? []).map((pp) => ({
                label: pp.label,
                documentation: markdown(pp.documentation)[0],
              })),
            })),
            activeSignature: r.activeSignature ?? 0,
            activeParameter: r.activeParameter ?? 0,
          },
          dispose() {},
        };
      },
    });

    m.languages.registerDefinitionProvider(lang, {
      provideDefinition: async (model, p, token) =>
        locations(
          m,
          await first(model, 'definitionProvider', (c) =>
            c.requestCancellable<LocationLike | LocationLike[]>('textDocument/definition', docParams(model, p), token),
          ),
        ),
    });

    m.languages.registerDeclarationProvider(lang, {
      provideDeclaration: async (model, p, token) =>
        locations(
          m,
          await first(model, 'declarationProvider', (c) =>
            c.requestCancellable<LocationLike | LocationLike[]>('textDocument/declaration', docParams(model, p), token),
          ),
        ),
    });

    m.languages.registerReferenceProvider(lang, {
      provideReferences: async (model, p, ctx, token) =>
        locations(
          m,
          await first(model, 'referencesProvider', (c) =>
            c.requestCancellable<LocationLike[]>(
              'textDocument/references',
              { ...docParams(model, p), context: { includeDeclaration: ctx.includeDeclaration } },
              token,
            ),
          ),
        ),
    });

    // Rename goes through the Refactoring Preview (refactor/commands.ts, F2),
    // so it is checked, guarded and one undo step across files.

    m.languages.registerDocumentFormattingEditProvider(lang, {
      provideDocumentFormattingEdits: async (model, options, token) => {
        const doc = docForModel(model);
        // C and C++: clang-format with the project's style or the chosen
        // brace style (format.braceStyle); clangd only without clang-format.
        if (doc && (lang === 'c' || lang === 'cpp')) {
          const text = model.getValue();
          try {
            const formatted = await ipc.formatDocument({
              path: doc.path,
              text,
              tabSize: options.tabSize,
              insertSpaces: options.insertSpaces,
              braceStyle: settings.get<string>('format.braceStyle') ?? 'attach',
            });
            if (token.isCancellationRequested || model.getValue() !== text) return [];
            // Monaco reduces the whole-text edit to the lines that changed.
            if (formatted !== null) return [{ range: model.getFullModelRange(), text: formatted }];
          } catch (e) {
            notify({ message: tr('Format Document failed'), detail: String(e), severity: 'warning', source: 'C/C++' });
            return [];
          }
        }
        const edits = await first(model, 'documentFormattingProvider', (c) =>
          c.requestCancellable<LspTextEdit[]>(
            'textDocument/formatting',
            {
              textDocument: { uri: doc ? lspFileUri(doc.path) : model.uri.toString() },
              options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
            },
            token,
          ),
        );
        return (edits ?? []).map((e) => ({ range: range(e.range), text: e.newText }));
      },
    });

    m.languages.registerDocumentSymbolProvider(lang, {
      provideDocumentSymbols: async (model, token) => {
        const doc = docForModel(model);
        type Sym = {
          name: string;
          detail?: string;
          kind: number;
          range: LspRange;
          selectionRange: LspRange;
          children?: Sym[];
        };
        const syms = await first(model, 'documentSymbolProvider', (c) =>
          c.requestCancellable<(Sym | { name: string; kind: number; location: { range: LspRange } })[]>(
            'textDocument/documentSymbol',
            { textDocument: { uri: doc ? lspFileUri(doc.path) : model.uri.toString() } },
            token,
          ),
        );
        const conv = (
          s: Sym | { name: string; kind: number; location: { range: LspRange } },
        ): Monaco.languages.DocumentSymbol => {
          const r = 'location' in s ? s.location.range : s.range;
          return {
            name: s.name,
            detail: 'detail' in s ? (s.detail ?? '') : '',
            kind: (s.kind - 1) as Monaco.languages.SymbolKind,
            tags: [],
            range: range(r),
            selectionRange: range('selectionRange' in s ? s.selectionRange : r),
            children: 'children' in s ? (s.children ?? []).map(conv) : undefined,
          };
        };
        return (syms ?? []).map(conv);
      },
    });
  }
}
