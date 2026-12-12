/** What the cursor is on, for the Refactor menus. */
import type * as Monaco from 'monaco-editor/editor/editor.api.js';
import type { Doc } from '../editor/documents.ts';
import type { LspPosition, LspRange } from '../lsp/client.ts';
import { lspFileUri, serversFor } from '../lsp/manager.ts';
import { type CursorContext, isName, parseHover } from './available.ts';
import { literalAt } from './constant.ts';

/** clangd answers in about a millisecond; a menu does not wait for a busy one. */
const PATIENCE_MS = 150;

interface DocumentSymbol {
  range: LspRange;
  selectionRange?: LspRange;
  children?: DocumentSymbol[];
}

const contains = (r: LspRange, p: LspPosition) =>
  (r.start.line < p.line || (r.start.line === p.line && r.start.character <= p.character)) &&
  (p.line < r.end.line || (p.line === r.end.line && p.character <= r.end.character));

/** The symbol declared at `p` (its name is there), if any. */
function declaredAt(symbols: DocumentSymbol[], p: LspPosition): DocumentSymbol | undefined {
  for (const s of symbols) {
    if (s.selectionRange && contains(s.selectionRange, p)) return s;
    const inner = s.children && declaredAt(s.children, p);
    if (inner) return inner;
  }
  return undefined;
}

/** The answer, or undefined when it failed or did not come in time. */
async function within<T>(work: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PATIENCE_MS);
  });
  try {
    return await Promise.race([work.catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** `sel`'s active end is the cursor. */
export async function cursorContext(doc: Doc, sel: Monaco.Selection): Promise<CursorContext> {
  const model = doc.model;
  const pos = sel.getPosition();
  const word = model.getWordAtPosition(pos);
  const line = model.getLineContent(pos.lineNumber);
  const literal = /^\s*#\s*include\b/.test(line) ? null : literalAt(line, pos.column - 1);
  // A selection of more than the name is about the code, not about the name;
  // a word in a string is part of the string.
  const named =
    isName(word?.word) &&
    !/["']/.test(literal ?? '') &&
    (sel.isEmpty() ||
      (sel.startLineNumber === sel.endLineNumber &&
        sel.startColumn >= (word?.startColumn ?? 0) &&
        sel.endColumn <= (word?.endColumn ?? 0)));
  const context: CursorContext = {
    path: doc.path,
    word: named ? word?.word : undefined,
    selection: !sel.isEmpty(),
    literal: !named && literal !== null,
  };
  if (!named || !word) return context;

  const servers = serversFor(model.getLanguageId());
  const textDocument = { uri: lspFileUri(doc.path) };
  const position = { line: pos.lineNumber - 1, character: word.startColumn - 1 };
  const hover = servers.find((s) => s.capabilities.hoverProvider);
  const outline = servers.find((s) => s.capabilities.documentSymbolProvider);
  const [info, symbols] = await Promise.all([
    hover &&
      within(
        hover.request<{ contents: { value?: string } | string } | null>('textDocument/hover', {
          textDocument,
          position,
        }),
      ),
    outline && within(outline.request<DocumentSymbol[] | null>('textDocument/documentSymbol', { textDocument })),
  ]);
  // "Nothing here" (a comment, a word of the toolchain's) is an answer too.
  if (info === null) return { ...context, word: undefined };
  const text = typeof info?.contents === 'string' ? info.contents : info?.contents?.value;
  context.symbol = text ? parseHover(text) : undefined;
  if (symbols) {
    const s = declaredAt(symbols, position);
    const end = s?.range.end;
    const last = end && end.character > 0 ? model.getLineContent(end.line + 1)[end.character - 1] : '';
    context.role = !s ? 'use' : last === '}' ? 'definition' : 'declaration';
  }
  return context;
}
