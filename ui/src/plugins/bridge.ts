/**
 * Connects plugin workers to the editor: Monaco providers that call into a
 * worker, cursor events, active-document access, and Markdown panels.
 */
import type { ActiveDocument, CompletionItem, CompletionKind, HoverResult, PanelContribution } from '@opcode/api';
import type { DocRef, ProviderKind, ProviderResult } from '@opcode/api/protocol';
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import { createStore } from 'solid-js/store';
import { docForModel } from '../editor/documents.ts';
import { activeDoc, editorIfCreated } from '../editor/editorHost.ts';
import { loadMonaco, type MonacoApi } from '../editor/monaco.ts';

export type ProvideFn = (
  providerId: number,
  doc: DocRef,
  position: { line: number; column: number },
) => Promise<ProviderResult>;

/** Versions each worker already has, per document uri (so text is sent once). */
export class DocSync {
  private sent = new Map<string, number>();
  ref(model: Monaco.editor.ITextModel): DocRef {
    const doc = docForModel(model);
    const uri = model.uri.toString();
    const version = model.getVersionId();
    const ref: DocRef = { uri, path: doc?.path ?? model.uri.fsPath, languageId: model.getLanguageId(), version };
    if (this.sent.get(uri) !== version) {
      ref.text = model.getValue();
      this.sent.set(uri, version);
    }
    return ref;
  }
  forget(uri: string): void {
    this.sent.delete(uri);
  }
  reset(): void {
    this.sent.clear();
  }
}

const COMPLETION_KIND: Record<CompletionKind, keyof typeof Monaco.languages.CompletionItemKind> = {
  keyword: 'Keyword',
  function: 'Function',
  variable: 'Variable',
  constant: 'Constant',
  snippet: 'Snippet',
  text: 'Text',
  operator: 'Operator',
  module: 'Module',
  property: 'Property',
  enum: 'EnumMember',
};

export async function registerPluginProvider(
  kind: ProviderKind,
  providerId: number,
  languageIds: string[],
  triggerCharacters: string[] | undefined,
  sync: DocSync,
  provide: ProvideFn,
): Promise<Monaco.IDisposable> {
  const m: MonacoApi = await loadMonaco();
  const disposables = languageIds.map((lang) => {
    if (kind === 'hover') {
      return m.languages.registerHoverProvider(lang, {
        provideHover: async (model, p) => {
          const r = (await provide(providerId, sync.ref(model), {
            line: p.lineNumber,
            column: p.column,
          })) as HoverResult | null;
          if (!r) return null;
          return {
            contents: r.contents.map((value) => ({ value, supportThemeIcons: false })),
            range: r.range
              ? {
                  startLineNumber: r.range.startLine,
                  startColumn: r.range.startColumn,
                  endLineNumber: r.range.endLine,
                  endColumn: r.range.endColumn,
                }
              : undefined,
          };
        },
      });
    }
    return m.languages.registerCompletionItemProvider(lang, {
      triggerCharacters,
      provideCompletionItems: async (model, p) => {
        const items = ((await provide(providerId, sync.ref(model), { line: p.lineNumber, column: p.column })) ??
          []) as CompletionItem[];
        const word = model.getWordUntilPosition(p);
        const range = {
          startLineNumber: p.lineNumber,
          endLineNumber: p.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        return {
          suggestions: items.map((it) => ({
            label: it.label,
            kind: m.languages.CompletionItemKind[COMPLETION_KIND[it.kind ?? 'text']],
            detail: it.detail,
            documentation: it.documentation ? { value: it.documentation } : undefined,
            insertText: it.insertText ?? it.label,
            insertTextRules: it.snippet ? m.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            sortText: it.sortText,
            filterText: it.filterText,
            range,
          })),
        };
      },
    });
  });
  return {
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}

export function activeDocument(): ActiveDocument | null {
  const ed = editorIfCreated();
  const doc = activeDoc();
  const model = ed?.getModel();
  if (!ed || !doc || !model || model !== doc.model) return null;
  const sel = ed.getSelection();
  const selection = sel
    ? {
        startLine: sel.startLineNumber,
        startColumn: sel.startColumn,
        endLine: sel.endLineNumber,
        endColumn: sel.endColumn,
      }
    : { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 };
  return {
    uri: model.uri.toString(),
    path: doc.path,
    languageId: model.getLanguageId(),
    text: model.getValue(),
    selection,
    selectedText: sel ? model.getValueInRange(sel) : '',
  };
}

export function replaceSelection(text: string): void {
  const ed = editorIfCreated();
  const sel = ed?.getSelection();
  if (!ed || !sel) throw new Error('no active editor');
  ed.executeEdits('plugin', [{ range: sel, text, forceMoveMarkers: true }]);
  ed.pushUndoStop();
}

export function setActiveText(text: string): void {
  const ed = editorIfCreated();
  const model = ed?.getModel();
  if (!ed || !model) throw new Error('no active editor');
  ed.pushUndoStop();
  ed.executeEdits('plugin', [{ range: model.getFullModelRange(), text }]);
  ed.pushUndoStop();
}

// ---------- Markdown panels ---------------------------------------------------

const [panelContent, setPanelContent] = createStore<Record<string, string>>({});

export { panelContent };

export function panelId(plugin: string, panel: string): string {
  return `plugin:${plugin}:${panel}`;
}

export function setPluginPanelContent(
  plugin: string,
  panels: PanelContribution[] | undefined,
  panel: string,
  markdown: string,
): string {
  if (!panels?.some((p) => p.id === panel)) throw new Error(`panel '${panel}' is not declared in contributes.panels`);
  const id = panelId(plugin, panel);
  setPanelContent(id, markdown);
  return id;
}
