// @ts-check
/** 6502 assembly: a build task that runs cc65's cl65 and reports its errors. */

/** @typedef {import('./types/index').OpcodeApi} OpcodeApi */
/** @typedef {import('./types/index').Diagnostic} Diagnostic */

/**
 * cc65 reports `file:line: Error: message` (also `Warning:`).
 * @param {string} output @returns {Map<string, Diagnostic[]>}
 */
export function parseCc65(output) {
  /** @type {Map<string, Diagnostic[]>} */
  const out = new Map();
  for (const line of output.split(/\r?\n/)) {
    const m = /^(.+?):(\d+): (Error|Warning|Note): (.*)$/.exec(line.trim());
    if (!m) continue;
    const n = Number(m[2]);
    const list = out.get(m[1]) ?? [];
    list.push({
      range: { startLine: n, startColumn: 1, endLine: n, endColumn: 200 },
      severity: m[3] === 'Error' ? 'error' : m[3] === 'Warning' ? 'warning' : 'info',
      message: m[4],
      source: 'cc65',
    });
    out.set(m[1], list);
  }
  return out;
}

/** @param {OpcodeApi} api @param {import('./types/index').PluginContext} ctx */
export function activate(api, ctx) {
  ctx.subscriptions.push(
    api.commands.registerCommand('{{id}}.build', async () => {
      const doc = await api.editor.getActiveDocument();
      if (doc?.languageId !== 'ca65') {
        api.ui.showNotification({ message: 'Open a ca65 file (.s65) to build it with cc65.', severity: 'info' });
        return null;
      }
      const cl65 = String((await api.settings.get('lang6502.cl65Path')) || 'cl65');
      const target = String((await api.settings.get('lang6502.target')) || 'c64');
      // cl65 picks the tool by file extension and rejects .s65, so assemble
      // with ca65 and link with ld65 (next to cl65, or on PATH).
      const bin = /[\\/]/.test(cl65) ? cl65.replace(/[\\/][^\\/]*$/, '\\') : '';
      const out = doc.path.replace(/\.[^.\\/]+$/, '.prg');
      const obj = doc.path.replace(/\.[^.\\/]+$/, '.o');
      const dir = doc.path.replace(/[\\/][^\\/]*$/, '');
      api.languages.clearDiagnostics();
      let r;
      try {
        r = await api.tasks.run({
          title: `ca65 ${target}`,
          program: `${bin}ca65${bin ? '.exe' : ''}`,
          args: ['-t', target, '-o', obj, doc.path],
          cwd: dir,
        });
        if (r.code === 0)
          r = await api.tasks.run({
            title: `ld65 ${target}`,
            program: `${bin}ld65${bin ? '.exe' : ''}`,
            args: ['-C', `${target}-asm.cfg`, '-u', '__EXEHDR__', '-o', out, obj, `${target}.lib`],
            cwd: dir,
          });
      } catch (e) {
        api.ui.showNotification({
          message: 'cc65 was not found',
          detail: `Install cc65 and set "lang6502.cl65Path" (${e})`,
          severity: 'error',
        });
        return null;
      }
      for (const [file, diags] of parseCc65(`${r.stdout}\n${r.stderr}`)) {
        const abs = /^[a-zA-Z]:[\\/]/.test(file) ? file : `${dir}\\${file}`;
        api.languages.setDiagnostics(abs, diags);
      }
      api.ui.showNotification({
        message: r.code === 0 ? `Built ${out}` : 'cc65 build failed',
        severity: r.code === 0 ? 'success' : 'error',
      });
      return { code: r.code, output: out };
    }),
  );
}

export const tests = {
  'parses cc65 errors'() {
    const m = parseCc65("t.s65:5: Error: Expected ':' after identifier\nt.s65:7: Warning: unused");
    const d = m.get('t.s65');
    if (d?.length !== 2 || d[0].severity !== 'error' || d[1].range.startLine !== 7) throw new Error(JSON.stringify(d));
  },
};
