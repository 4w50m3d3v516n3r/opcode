// @ts-check
/** Reference plugin: hover docs for a language, and a build command that
 *  runs an external tool and turns its output into problems. */

/** @typedef {import('../../types/index').OpcodeApi} OpcodeApi */
/** @typedef {import('../../types/index').PluginContext} PluginContext */
/** @typedef {import('../../types/index').Diagnostic} Diagnostic */

/** @type {Record<string, string>} */
const DOCS = {
  mov: 'Copy the source operand into the destination register.',
  add: 'Add the source to the destination; sets the flags.',
  sub: 'Subtract the source from the destination; sets the flags.',
  cmp: 'Subtract without storing the result; only sets the flags.',
  jmp: 'Jump to a label.',
  beq: 'Branch if the last comparison was equal (Z set).',
  bne: 'Branch if the last comparison was not equal (Z clear).',
};

/**
 * `file:line: message` lines → problems.
 * @param {string} output @returns {Map<string, Diagnostic[]>}
 */
export function parseErrors(output) {
  /** @type {Map<string, Diagnostic[]>} */
  const byFile = new Map();
  for (const line of output.split(/\r?\n/)) {
    const m = /^(.+?):(\d+):\s*(?:(error|warning):\s*)?(.*)$/.exec(line);
    if (!m) continue;
    const [, file, ln, sev, message] = m;
    const n = Number(ln);
    const list = byFile.get(file) ?? [];
    list.push({
      range: { startLine: n, startColumn: 1, endLine: n, endColumn: 200 },
      severity: sev === 'warning' ? 'warning' : 'error',
      message,
    });
    byFile.set(file, list);
  }
  return byFile;
}

/** @param {OpcodeApi} api @param {PluginContext} ctx */
export function activate(api, ctx) {
  ctx.subscriptions.push(
    api.languages.registerHoverProvider('refasm', {
      provideHover(doc, pos) {
        // The word under the cursor (columns are 1-based).
        for (const m of doc.lineAt(pos.line).matchAll(/[A-Za-z]+/g)) {
          const start = (m.index ?? 0) + 1;
          if (pos.column < start || pos.column > start + m[0].length) continue;
          const word = m[0].toLowerCase();
          return DOCS[word] ? { contents: [`**${word}** — ${DOCS[word]}`] } : null;
        }
        return null;
      },
    }),
    api.commands.registerCommand('ref-language.build', async () => {
      const active = await api.editor.getActiveDocument();
      if (active?.languageId !== 'refasm') {
        api.ui.showNotification({ message: 'Open a .rasm file first.', severity: 'info' });
        return null;
      }
      const assembler = await api.settings.get('refLanguage.assembler');
      if (!assembler) {
        api.ui.showNotification({
          message: 'No assembler configured',
          detail: 'Set "refLanguage.assembler" in Settings.',
          severity: 'warning',
        });
        return null;
      }
      api.languages.clearDiagnostics();
      const r = await api.tasks.run({ title: 'RefAsm', program: String(assembler), args: [active.path] });
      for (const [file, diags] of parseErrors(`${r.stdout}\n${r.stderr}`)) api.languages.setDiagnostics(file, diags);
      api.ui.showNotification({
        message: r.code === 0 ? 'Assembled' : 'Assembly failed',
        severity: r.code === 0 ? 'success' : 'error',
      });
      return r.code;
    }),
  );
}

export const tests = {
  'parses tool errors'() {
    const m = parseErrors('a.rasm:3: error: unknown mnemonic\nnoise\na.rasm:7: warning: unused label');
    const d = m.get('a.rasm');
    if (d?.length !== 2 || d[0].range.startLine !== 3 || d[1].severity !== 'warning')
      throw new Error(JSON.stringify(d));
  },
};
