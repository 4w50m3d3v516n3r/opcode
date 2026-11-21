/**
 * asm-docs: offline x86 instruction docs for NASM and GAS.
 * Built only on the public plugin API (@opcode/api).
 */
import type { CompletionItem, CursorEvent, OpcodeApi, PluginContext, TextDocument } from '@opcode/api';
import { AsmDocs, type Db, mnemonicOfLine, type Reference, type Syntax, wordAt } from './db.ts';
import { attToIntel, convertGasFile, intelToAtt, syntaxAt } from './translate.ts';

let docs: AsmDocs | undefined;

async function load(ctx: PluginContext): Promise<AsmDocs> {
  const get = async <T>(file: string): Promise<T> => {
    const res = await fetch(`${ctx.baseUrl}data/${file}`);
    if (!res.ok) throw new Error(`could not load ${file}: HTTP ${res.status}`);
    return (await res.json()) as T;
  };
  const [db, descriptions, ref] = await Promise.all([
    get<Db>('x86.json'),
    get<Record<string, string>>('descriptions.json'),
    get<Reference>('reference.json'),
  ]);
  return new AsmDocs(db, descriptions, ref);
}

type Lang = 'nasm' | 'gas';

async function syntaxFor(
  api: OpcodeApi,
  doc: { languageId: string; getText(): string },
  line: number,
): Promise<Syntax> {
  if (doc.languageId === 'nasm') return 'intel';
  const assumed = ((await api.settings.get<string>('gas.assumedSyntax')) ?? 'att') as Syntax;
  return syntaxAt(doc.getText().split(/\r?\n/), line - 1, assumed);
}

function translateLine(d: AsmDocs, line: string, syntax: Syntax, lang: Lang): string | null {
  const code = line.trim();
  if (!code || code.startsWith('.') || code.startsWith('%') || /^[;#]/.test(code)) return null;
  if (syntax === 'intel') return intelToAtt(code, d.isMnemonic);
  return attToIntel(code, d.isMnemonic, lang === 'nasm' ? 'nasm' : 'gas');
}

function hoverFor(
  d: AsmDocs,
  doc: TextDocument,
  line: number,
  column: number,
  syntax: Syntax,
  showTranslation: boolean,
): string[] | null {
  const lang = doc.languageId as Lang;
  const text = doc.lineAt(line);
  const w = wordAt(text, column);
  if (!w) return null;
  const word = w.word;
  const mnemonic = mnemonicOfLine(text, lang);
  if (mnemonic && word.toLowerCase() === mnemonic) {
    const md = d.instructionDoc(word, syntax, false);
    if (!md) return null;
    const out = [md];
    if (showTranslation) {
      const t = translateLine(d, text, syntax, lang);
      if (t) out.push(`**${syntax === 'intel' ? 'AT&T' : 'Intel'}:** \`${t.replace(/`/g, "'")}\``);
    }
    return out;
  }
  const reg = d.registerDoc(word);
  if (reg) return [reg];
  const dir = d.directiveDoc(word, lang) ?? (lang === 'nasm' ? d.directiveDoc(word.replace(/^%/, '%'), lang) : null);
  return dir ? [dir] : null;
}

function completions(d: AsmDocs, lang: Lang, line: string, column: number, syntax: Syntax): CompletionItem[] {
  const before = line.slice(0, column - 1);
  const atMnemonic = /^\s*(?:[A-Za-z_.$@?][\w.$@?]*:\s*)?(?:(?:lock|rep\w*)\s+)?[A-Za-z]*$/i.test(before);
  if (lang === 'gas' && /(^|\s)\.[\w]*$/.test(before)) {
    return Object.entries(d.ref.gasDirectives).map(([k, v]) => ({
      label: k,
      kind: 'keyword',
      documentation: v,
      insertText: k,
    }));
  }
  if (atMnemonic) {
    return Object.keys(d.db.instructions)
      .concat(Object.keys(d.db.aliases))
      .map((m) => {
        const i = d.db.instructions[d.resolve(m)?.canonical ?? m];
        const first = i?.o[0] ? ` ${syntax === 'att' ? i.o[0].split(', ').reverse().join(', ') : i.o[0]}` : '';
        return {
          label: m,
          kind: 'function' as const,
          detail: `${m}${first}`,
          documentation: d.instructionDoc(m, syntax, false) ?? undefined,
          sortText: (i?.e.includes('BASE') ? '0' : '1') + m,
        };
      });
  }
  // Operand position: registers (and NASM size keywords).
  const regs = d.ref.registers
    .flatMap((r) => r.names)
    .concat(
      Array.from({ length: 16 }, (_, n) => `xmm${n}`),
      Array.from({ length: 16 }, (_, n) => `ymm${n}`),
    );
  const items: CompletionItem[] = regs.map((r) => ({
    label: syntax === 'att' && lang === 'gas' ? `%${r}` : r,
    kind: 'variable',
    insertText: r,
    filterText: r,
  }));
  if (lang === 'nasm')
    for (const s of ['byte', 'word', 'dword', 'qword', 'rel']) items.push({ label: s, kind: 'keyword' });
  return items;
}

export async function activate(api: OpcodeApi, ctx: PluginContext): Promise<void> {
  const t0 = performance.now();
  docs = await load(ctx);
  const d = docs;
  api.log.info(`loaded ${d.db.meta.count} mnemonics in ${(performance.now() - t0).toFixed(0)} ms`);

  ctx.subscriptions.push(
    api.languages.registerHoverProvider(['nasm', 'gas'], {
      async provideHover(doc, pos) {
        const syntax = await syntaxFor(api, doc, pos.line);
        const show = (await api.settings.get<boolean>('asmDocs.showTranslation')) ?? true;
        const contents = hoverFor(d, doc, pos.line, pos.column, syntax, show);
        return contents ? { contents } : null;
      },
    }),
    api.languages.registerCompletionProvider(['nasm', 'gas'], {
      triggerCharacters: ['%', '.'],
      async provideCompletionItems(doc, pos) {
        const syntax = await syntaxFor(api, doc, pos.line);
        return completions(d, doc.languageId as Lang, doc.lineAt(pos.line), pos.column, syntax);
      },
    }),
  );

  // Docs pane follows the cursor.
  let last = '';
  const showDocsFor = async (e: Pick<CursorEvent, 'languageId' | 'lineText' | 'position' | 'word'>, reveal = false) => {
    if (e.languageId !== 'nasm' && e.languageId !== 'gas') return;
    const lang = e.languageId as Lang;
    const active = await api.editor.getActiveDocument();
    const syntax: Syntax =
      lang === 'nasm'
        ? 'intel'
        : syntaxAt(
            (active?.text ?? '').split(/\r?\n/),
            e.position.line - 1,
            ((await api.settings.get<string>('gas.assumedSyntax')) ?? 'att') as Syntax,
          );
    const word = e.word ?? wordAt(e.lineText, e.position.column)?.word ?? mnemonicOfLine(e.lineText, lang) ?? '';
    const mnemonic = mnemonicOfLine(e.lineText, lang);
    let md = mnemonic ? d.instructionDoc(mnemonic, syntax, true) : null;
    if (word && mnemonic !== word.toLowerCase()) md = d.registerDoc(word) ?? d.directiveDoc(word, lang) ?? md;
    if (md && mnemonic) {
      const t = translateLine(d, e.lineText, syntax, lang);
      if (t) md += `\n\n## This line in ${syntax === 'intel' ? 'AT&T' : 'Intel'} syntax\n\`\`\`\n${t}\n\`\`\``;
    }
    if (!md || md === last) {
      if (reveal) api.ui.revealPanel('docs');
      return;
    }
    last = md;
    api.ui.setPanelContent('docs', md);
    if (reveal) api.ui.revealPanel('docs');
  };

  ctx.subscriptions.push(
    api.editor.onDidChangeCursor(async (e) => {
      if ((await api.settings.get<boolean>('asmDocs.followCursor')) ?? true) await showDocsFor(e);
    }),
    api.commands.registerCommand('asmDocs.showDocs', async () => {
      const doc = await api.editor.getActiveDocument();
      if (!doc) return;
      const line = doc.text.split(/\r?\n/)[doc.selection.startLine - 1] ?? '';
      await showDocsFor(
        {
          languageId: doc.languageId,
          lineText: line,
          position: { line: doc.selection.startLine, column: doc.selection.startColumn },
        },
        true,
      );
    }),
    api.commands.registerCommand('asmDocs.convertFile', async () => {
      const doc = await api.editor.getActiveDocument();
      if (doc?.languageId !== 'gas') throw new Error('Open a GAS (.s/.S) file to convert it');
      const assumed = ((await api.settings.get<string>('gas.assumedSyntax')) ?? 'att') as Syntax;
      const lines = doc.text.split(/\r?\n/);
      const now = syntaxAt(lines, lines.length - 1, assumed);
      const target: Syntax = now === 'intel' ? 'att' : 'intel';
      await api.editor.setText(convertGasFile(doc.text, target, d.isMnemonic, assumed));
      api.ui.showNotification({
        message: `Converted to ${target === 'intel' ? 'Intel' : 'AT&T'} syntax`,
        severity: 'success',
      });
    }),
    api.commands.registerCommand('asmDocs.convertSelection', async () => {
      const doc = await api.editor.getActiveDocument();
      if (!doc?.selectedText) throw new Error('Select some instructions first');
      const lang = doc.languageId as Lang;
      const assumed = ((await api.settings.get<string>('gas.assumedSyntax')) ?? 'att') as Syntax;
      const syntax: Syntax =
        lang === 'nasm' ? 'intel' : syntaxAt(doc.text.split(/\r?\n/), doc.selection.startLine - 1, assumed);
      const out = doc.selectedText
        .split(/\r?\n/)
        .map((l) => {
          const indent = /^\s*/.exec(l)?.[0] ?? '';
          const t = translateLine(d, l, syntax, lang);
          return t === null ? l : indent + t;
        })
        .join(doc.selectedText.includes('\r\n') ? '\r\n' : '\n');
      await api.editor.replaceSelection(out);
    }),
  );
}

export function deactivate(): void {
  docs = undefined;
}
