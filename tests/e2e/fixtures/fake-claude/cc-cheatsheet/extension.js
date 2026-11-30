// @ts-check
/** Win64 calling-convention cheat sheet that follows the cursor and
 *  highlights the registers the current function uses. */

/** @typedef {import('./types/index').OpcodeApi} OpcodeApi */

const ARGS_INT = ['rcx', 'rdx', 'r8', 'r9'];
const ARGS_FP = ['xmm0', 'xmm1', 'xmm2', 'xmm3'];
const VOLATILE = ['rax', 'rcx', 'rdx', 'r8', 'r9', 'r10', 'r11', 'xmm0', 'xmm1', 'xmm2', 'xmm3', 'xmm4', 'xmm5'];
const NONVOLATILE = ['rbx', 'rbp', 'rdi', 'rsi', 'rsp', 'r12', 'r13', 'r14', 'r15', 'xmm6–xmm15'];

/** 32/16/8-bit names → their 64-bit register. */
const ALIAS = {};
for (const [r64, ...subs] of [
  ['rax', 'eax', 'ax', 'al', 'ah'],
  ['rbx', 'ebx', 'bx', 'bl', 'bh'],
  ['rcx', 'ecx', 'cx', 'cl', 'ch'],
  ['rdx', 'edx', 'dx', 'dl', 'dh'],
  ['rsi', 'esi', 'si', 'sil'],
  ['rdi', 'edi', 'di', 'dil'],
  ['rbp', 'ebp', 'bp', 'bpl'],
  ['rsp', 'esp', 'sp', 'spl'],
]) {
  ALIAS[r64] = r64;
  for (const s of subs) ALIAS[s] = r64;
}
for (let n = 8; n <= 15; n++) for (const s of ['', 'd', 'w', 'b']) ALIAS[`r${n}${s}`] = `r${n}`;
for (let n = 0; n <= 15; n++) ALIAS[`xmm${n}`] = `xmm${n}`;

/**
 * The function around `line` (1-based): its name, and for assembly the
 * registers it mentions, for C/C++ the registers its parameters arrive in.
 * @param {string[]} lines @param {number} line @param {string} lang
 */
export function analyse(lines, line, lang) {
  const asm = lang === 'nasm' || lang === 'gas' || lang === 'gas-att' || lang === 'gas-intel';
  if (asm) {
    // A function = from a non-local label to the next one.
    const isLabel = (l) => /^\s*([A-Za-z_][\w$@]*)\s*:/.exec(l);
    let start = -1;
    for (let i = line - 1; i >= 0; i--)
      if (isLabel(lines[i] ?? '')) {
        start = i;
        break;
      }
    if (start < 0) return null;
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++)
      if (isLabel(lines[i] ?? '')) {
        end = i;
        break;
      }
    const name = isLabel(lines[start] ?? '')?.[1] ?? '?';
    const used = new Set();
    for (const l of lines.slice(start, end)) {
      const code = l.replace(/[;#].*$/, '').toLowerCase();
      for (const m of code.matchAll(/%?\b([a-z][a-z0-9]{1,4})\b/g)) if (ALIAS[m[1]]) used.add(ALIAS[m[1]]);
    }
    return { name, used: [...used], params: [] };
  }
  // C/C++: the nearest function header above the cursor.
  for (let i = line - 1; i >= 0; i--) {
    const m = /^[\w\s*&:<>,]*?\b([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(const)?\s*\{?\s*$/.exec(lines[i] ?? '');
    if (!m || /^\s*(if|for|while|switch|return)\b/.test(lines[i] ?? '')) continue;
    const params = m[2].trim() && m[2].trim() !== 'void' ? m[2].split(',').map((p) => p.trim()) : [];
    const used = [];
    const mapped = params.slice(0, 4).map((p, k) => {
      const fp = /\b(float|double)\b/.test(p) && !p.includes('*');
      const reg = fp ? ARGS_FP[k] : ARGS_INT[k];
      used.push(reg);
      return { param: p, reg };
    });
    return { name: m[1], used, params: mapped, stack: params.slice(4) };
  }
  return null;
}

/** @param {ReturnType<typeof analyse>} fn */
export function render(fn) {
  const mark = (r) => (fn?.used.includes(r) ? `**${r}** ◀` : r);
  const out = ['### Win64 calling convention', ''];
  if (fn) {
    out.push(
      `Function \`${fn.name}\` uses: ${fn.used.length ? fn.used.map((r) => `\`${r}\``).join(', ') : 'no registers found'}`,
      '',
    );
    if (fn.params.length) {
      out.push('| Parameter | Arrives in |', '| --- | --- |');
      for (const p of fn.params) out.push(`| \`${p.param}\` | **${p.reg}** |`);
      if (fn.stack?.length) out.push(`| ${fn.stack.length} more | stack, above the 32-byte shadow space |`);
      out.push('');
    }
  } else out.push('_Put the cursor inside a function._', '');
  out.push(
    '| Role | Registers |',
    '| --- | --- |',
    `| Integer arguments 1–4 | ${ARGS_INT.map(mark).join(', ')} |`,
    `| Float arguments 1–4 | ${ARGS_FP.map(mark).join(', ')} |`,
    `| Return value | ${mark('rax')} (integer), ${mark('xmm0')} (float) |`,
    `| Volatile (caller-saved) | ${VOLATILE.map(mark).join(', ')} |`,
    `| Non-volatile (callee-saved) | ${NONVOLATILE.map(mark).join(', ')} |`,
    '',
    'The caller reserves 32 bytes of shadow space; `rsp` is 16-byte aligned at each `call`.',
  );
  return out.join('\n');
}

/** @param {OpcodeApi} api @param {import('./types/index').PluginContext} ctx */
export function activate(api, ctx) {
  let last = '';
  const update = async (line) => {
    const doc = await api.editor.getActiveDocument();
    if (!doc) return;
    const md = render(analyse(doc.text.split(/\r?\n/), line ?? doc.selection.startLine, doc.languageId));
    if (md !== last) {
      last = md;
      api.ui.setPanelContent('sheet', md);
    }
  };
  ctx.subscriptions.push(
    api.editor.onDidChangeCursor((e) => void update(e.position.line)),
    api.commands.registerCommand('{{id}}.show', async () => {
      api.ui.revealPanel('sheet');
      await update();
    }),
  );
  api.ui.setPanelContent('sheet', render(null));
}

export const tests = {
  'finds registers in a NASM function'() {
    const f = analyse(['sum:', '  mov eax, ecx', '  add eax, edx', '  ret', 'other:', '  xor r8d, r8d'], 2, 'nasm');
    if (f?.name !== 'sum' || !f.used.includes('rcx') || !f.used.includes('rdx') || f.used.includes('r8'))
      throw new Error(JSON.stringify(f));
  },
  'maps C parameters to registers'() {
    const f = analyse(['int add(int a, double b, char *c) {', '  return a;', '}'], 2, 'c');
    if (f?.params.map((p) => p.reg).join() !== 'rcx,xmm1,r8') throw new Error(JSON.stringify(f));
  },
};
