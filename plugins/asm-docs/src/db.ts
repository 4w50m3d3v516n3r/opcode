/** The opcode database and Markdown rendering of instruction/register/directive docs. */

export interface Instr {
  /** family: data | arith | control | simd | system */
  f: string;
  /** XED category */
  c: string;
  /** extensions */
  e: string[];
  /** ISA sets */
  s: string[];
  /** Intel-syntax operand forms */
  o: string[];
  /** APX-only (EVEX-promoted) forms */
  apx?: string[];
  /** flags: t tested, m modified, 0 cleared, 1 set, u undefined */
  fl?: Partial<Record<'t' | 'm' | '0' | '1' | 'u', string>>;
}

export interface Db {
  meta: { source: string; license: string; count: number };
  cpuid: Record<string, string[]>;
  aliases: Record<string, string>;
  instructions: Record<string, Instr>;
}

export interface Reference {
  registers: { names: string[]; role: string; volatile?: boolean }[];
  vectorRegisters: string;
  maskRegisters: string;
  win64: string[];
  prefixes: Record<string, string>;
  nasmDirectives: Record<string, string>;
  gasDirectives: Record<string, string>;
}

export type Syntax = 'intel' | 'att';

export class AsmDocs {
  private regIndex = new Map<string, Reference['registers'][number]>();
  constructor(
    readonly db: Db,
    readonly descriptions: Record<string, string>,
    readonly ref: Reference,
  ) {
    for (const r of ref.registers) for (const n of r.names) this.regIndex.set(n, r);
  }

  /** Canonical mnemonic for a word, resolving aliases and AT&T size suffixes. */
  resolve(word: string, syntax: Syntax = 'intel'): { name: string; canonical: string; suffix?: string } | null {
    const w = word.toLowerCase();
    const direct = this.db.instructions[w] ? w : this.db.aliases[w];
    if (direct) return { name: w, canonical: direct };
    if (syntax === 'att' && /[bwlqst]$/.test(w)) {
      const base = w.slice(0, -1);
      const c = this.db.instructions[base] ? base : this.db.aliases[base];
      if (c) return { name: base, canonical: c, suffix: w.slice(-1) };
    }
    const mz = /^mov([sz])([bwl])([wlq])$/.exec(w);
    if (syntax === 'att' && mz)
      return { name: w, canonical: mz[1] === 's' && mz[2] === 'l' ? 'movsxd' : `mov${mz[1]}x` };
    return null;
  }

  isMnemonic = (m: string): boolean => !!(this.db.instructions[m] || this.db.aliases[m]);

  description(canonical: string): string | undefined {
    return (
      this.descriptions[canonical] ??
      (this.db.aliases[canonical] ? this.descriptions[this.db.aliases[canonical] as string] : undefined)
    );
  }

  /** Short summary used in hovers and completion details. */
  summary(canonical: string): string {
    const i = this.db.instructions[canonical];
    if (!i) return '';
    return this.description(canonical) ?? `${CATEGORY[i.c] ?? titleCase(i.c)} instruction (${i.e.join(', ')}).`;
  }

  register(word: string): Reference['registers'][number] | undefined {
    return this.regIndex.get(word.toLowerCase().replace(/^%/, ''));
  }

  /** Markdown for one instruction. `full` adds every form, APX forms and CPUID. */
  instructionDoc(word: string, syntax: Syntax, full: boolean): string | null {
    const r = this.resolve(word, syntax);
    if (!r) return null;
    const i = this.db.instructions[r.canonical] as Instr;
    const lines: string[] = [];
    const alias = r.name !== r.canonical && !r.suffix ? ` (alias of \`${r.canonical}\`)` : '';
    const suffix = r.suffix ? ` · AT&T size suffix \`${r.suffix}\` = ${SUFFIX_NAME[r.suffix] ?? r.suffix}` : '';
    lines.push(`${full ? '# ' : ''}**${r.name.toUpperCase()}**${alias}${suffix}`, '');
    lines.push(`*${FAMILY[i.f] ?? i.f} · ${i.e.filter((e) => !e.startsWith('APX')).join(', ') || i.e.join(', ')}*`);
    lines.push('', this.summary(r.canonical), '');
    const forms = full ? i.o : i.o.slice(0, 6);
    // Show forms under the name the user wrote (jne, not XED's canonical jnz).
    const shownName = r.name;
    if (forms.length && !(forms.length === 1 && forms[0] === '')) {
      const shown = forms.map((f) => formIn(shownName, f, syntax));
      lines.push(full ? '## Forms' : '', '```', ...shown, '```');
      if (!full && i.o.length > forms.length)
        lines.push(`*+${i.o.length - forms.length} more forms in the docs pane (Ctrl+K Ctrl+I)*`);
    }
    if (full && i.apx?.length)
      lines.push(
        '',
        '## APX forms (EVEX-promoted, new data destination)',
        '```',
        ...i.apx.map((f) => formIn(shownName, f, syntax)),
        '```',
      );
    const flags = flagLines(i.fl);
    // Two trailing spaces: Markdown line breaks between flag rows.
    if (flags.length) lines.push('', ...(full ? ['## Flags', ''] : []), ...flags.map((f) => `${f}  `));
    if (full) {
      const cpuid = [...new Set(i.s.flatMap((s) => this.db.cpuid[s] ?? []))];
      lines.push('', '## Requirements', `ISA sets: ${i.s.map((s) => `\`${s}\``).join(', ')}`);
      if (cpuid.length) lines.push('', ...cpuid.map((c) => `- \`${c}\``));
      if (/^call$/.test(r.canonical)) lines.push('', '## Win64 call checklist', ...this.ref.win64.map((w) => `- ${w}`));
      lines.push(
        '',
        `<sub>Data: ${this.db.meta.source.split(' @ ')[0]} (Apache-2.0). Latency/throughput tables are not bundled; see uops.info.</sub>`,
      );
    }
    return lines.join('\n');
  }

  registerDoc(word: string): string | null {
    const w = word.toLowerCase().replace(/^%/, '');
    const r = this.register(w);
    if (r) {
      const sizes = r.names.map((n) => `\`${n}\``).join(' ⊃ ');
      const vol =
        r.volatile === undefined
          ? ''
          : `\n\nWin64: **${r.volatile ? 'volatile' : 'non-volatile'}** (${r.volatile ? 'caller-saved' : 'callee-saved'}).`;
      return `**${w}** — ${sizeOf(w)}\n\n${sizes}\n\n${r.role}${vol}`;
    }
    if (/^[xyz]mm\d+$/.test(w))
      return `**${w}** — ${w[0] === 'x' ? 128 : w[0] === 'y' ? 256 : 512}-bit vector register\n\n${this.ref.vectorRegisters}`;
    if (/^k[0-7]$/.test(w)) return `**${w}** — AVX-512 opmask register\n\n${this.ref.maskRegisters}`;
    return null;
  }

  directiveDoc(word: string, lang: 'nasm' | 'gas'): string | null {
    const w = word.toLowerCase();
    const table = lang === 'nasm' ? this.ref.nasmDirectives : this.ref.gasDirectives;
    const d = table[w] ?? this.ref.prefixes[w];
    return d ? `**${w}**\n\n${d}` : null;
  }
}

const SUFFIX_NAME: Record<string, string> = {
  b: 'byte (8)',
  w: 'word (16)',
  l: 'long (32)',
  q: 'quad (64)',
  s: 'single',
  t: 'ten-byte (80)',
};
const FAMILY: Record<string, string> = {
  data: 'Data movement',
  arith: 'Arithmetic & logic',
  control: 'Control flow',
  simd: 'SIMD / floating point',
  system: 'System',
};
const CATEGORY: Record<string, string> = {
  BINARY: 'Integer arithmetic',
  LOGICAL: 'Bitwise logic',
  SHIFT: 'Shift',
  ROTATE: 'Rotate',
  BITBYTE: 'Bit manipulation',
  DATAXFER: 'Data transfer',
  COND_BR: 'Conditional branch',
  UNCOND_BR: 'Jump',
  CALL: 'Call',
  RET: 'Return',
  STRINGOP: 'String',
  SSE: 'SSE',
  AVX: 'AVX',
  AVX2: 'AVX2',
  AVX512: 'AVX-512',
  X87_ALU: 'x87 floating-point',
  SYSTEM: 'System',
  KMASK: 'Mask register',
  VFMA: 'Fused multiply-add',
  CONVERT: 'Conversion',
  CMOV: 'Conditional move',
  SETCC: 'Set byte on condition',
  MISC: 'Miscellaneous',
};

function titleCase(s: string): string {
  return s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
}

function sizeOf(reg: string): string {
  if (/^r(?:[abcd]x|[sd]i|[sb]p|\d+)$/.test(reg) || reg === 'rip') return '64-bit';
  if (/^e/.test(reg) || /d$/.test(reg)) return '32-bit';
  if (/[lh]$/.test(reg) || /b$/.test(reg)) return '8-bit';
  return '16-bit';
}

/** Show a form in the chosen syntax: AT&T reverses operand order. */
export function formIn(mnemonic: string, form: string, syntax: Syntax): string {
  if (!form) return mnemonic;
  if (syntax === 'intel') return `${mnemonic} ${form}`;
  return `${mnemonic} ${form.split(', ').reverse().join(', ')}`;
}

const FLAG_LABEL: [keyof NonNullable<Instr['fl']>, string][] = [
  ['t', 'Reads'],
  ['m', 'Writes'],
  ['0', 'Clears'],
  ['1', 'Sets'],
  ['u', 'Undefined'],
];

export function flagLines(fl: Instr['fl']): string[] {
  if (!fl) return [];
  return FLAG_LABEL.filter(([k]) => fl[k]).map(
    ([k, label]) =>
      `${label}: ${(fl[k] as string)
        .toUpperCase()
        .split(' ')
        .map((f) => `\`${f}\``)
        .join(' ')}`,
  );
}

/** Word at a 1-based column, using assembler identifier characters. */
export function wordAt(line: string, column: number): { word: string; start: number; end: number } | null {
  const re = /%?[A-Za-z_.$@?][\w.$@?#~]*/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const start = m.index + 1;
    const end = start + m[0].length;
    if (column >= start && column <= end) return { word: m[0], start, end };
  }
  return null;
}

/** Strip comments; return the instruction mnemonic of a line (after label and prefixes). */
export function mnemonicOfLine(line: string, lang: 'nasm' | 'gas'): string | null {
  let code = line;
  const c = lang === 'nasm' ? code.indexOf(';') : code.search(/#|\/\//);
  if (c >= 0) code = code.slice(0, c);
  code = code.replace(/^\s*[A-Za-z_.$@?][\w.$@?]*:\s*/, '').trim();
  const words = code.split(/\s+/);
  while (words.length > 1 && /^(lock|rep|repe|repz|repne|repnz|bnd|notrack)$/i.test(words[0] as string)) words.shift();
  const w = words[0];
  return w && /^[A-Za-z][\w.]*$/.test(w) && !w.startsWith('.') ? w.toLowerCase() : null;
}
