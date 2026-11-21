/**
 * Intel ↔ AT&T syntax translation for single x86 instructions and whole GAS
 * files. Pure functions, no DB dependency except an optional `isMnemonic`
 * predicate used to strip AT&T size suffixes reliably.
 */

const GP: Record<number, string[]> = {
  8: ['al', 'bl', 'cl', 'dl', 'ah', 'bh', 'ch', 'dh', 'sil', 'dil', 'bpl', 'spl', ...range(8, 16).map((n) => `r${n}b`)],
  16: ['ax', 'bx', 'cx', 'dx', 'si', 'di', 'bp', 'sp', ...range(8, 16).map((n) => `r${n}w`)],
  32: ['eax', 'ebx', 'ecx', 'edx', 'esi', 'edi', 'ebp', 'esp', ...range(8, 16).map((n) => `r${n}d`)],
  64: ['rax', 'rbx', 'rcx', 'rdx', 'rsi', 'rdi', 'rbp', 'rsp', ...range(8, 16).map((n) => `r${n}`)],
};

function range(a: number, b: number): number[] {
  return Array.from({ length: b - a }, (_, i) => a + i);
}

const GP_SIZE = new Map<string, number>(Object.entries(GP).flatMap(([s, regs]) => regs.map((r) => [r, Number(s)])));
const OTHER_REG =
  /^(?:[xyz]mm(?:[12]?\d|3[01])|mm[0-7]|k[0-7]|tmm[0-7]|st(?:\([0-7]\)|[0-7])?|[cdefgs]s|rip|eip|cr\d+|dr\d+|bnd[0-3])$/;

export function isRegister(s: string): boolean {
  const r = s.toLowerCase();
  return GP_SIZE.has(r) || OTHER_REG.test(r);
}

export function registerSize(s: string): number | undefined {
  return GP_SIZE.get(s.toLowerCase());
}

const SUFFIX: Record<number, string> = { 8: 'b', 16: 'w', 32: 'l', 64: 'q' };
const SUFFIX_SIZE: Record<string, number> = { b: 8, w: 16, l: 32, q: 64 };
const PTR_SIZE: Record<string, number> = {
  byte: 8,
  word: 16,
  dword: 32,
  qword: 64,
  tbyte: 80,
  tword: 80,
  xmmword: 128,
  oword: 128,
  ymmword: 256,
  yword: 256,
  zmmword: 512,
  zword: 512,
};
const GAS_PTR: Record<number, string> = {
  8: 'byte',
  16: 'word',
  32: 'dword',
  64: 'qword',
  80: 'tbyte',
  128: 'xmmword',
  256: 'ymmword',
  512: 'zmmword',
};
const NASM_PTR: Record<number, string> = {
  8: 'byte',
  16: 'word',
  32: 'dword',
  64: 'qword',
  80: 'tword',
  128: 'oword',
  256: 'yword',
  512: 'zword',
};

const BRANCHES = /^(?:j[a-z]+|call|jmp|loop[a-z]*)$/;
const PREFIXES = new Set(['lock', 'rep', 'repe', 'repz', 'repne', 'repnz', 'notrack', 'bnd', 'data16', 'addr32']);
/** Mnemonics that never take an AT&T size suffix. */
const NO_SUFFIX =
  /^(?:j[a-z]+|call|ret|jmp|loop[a-z]*|nop|syscall|int3?|leave|hlt|cpuid|ud2|pause|[a-z]*fence|v[a-z0-9]+|[a-z]*(?:ps|pd|ss|sd)|p(?!ush|op)[a-z0-9]+|f[a-z0-9]+|k[a-z0-9]+|movdq[au]|movq|movd|cvt[a-z0-9]+|lzcnt|tzcnt|popcnt|bswap|setn?[a-z]+|cmovn?[a-z]+)$/;

const SPECIAL_I2A: Record<string, string> = {
  cbw: 'cbtw',
  cwde: 'cwtl',
  cdqe: 'cltq',
  cwd: 'cwtd',
  cdq: 'cltd',
  cqo: 'cqto',
};
const SPECIAL_A2I: Record<string, string> = Object.fromEntries(Object.entries(SPECIAL_I2A).map(([k, v]) => [v, k]));

export interface Parsed {
  label?: string;
  prefixes: string[];
  mnemonic: string;
  operands: string[];
  comment?: string;
}

/** Split operands at top-level commas (not inside [] or ()). */
export function splitOperands(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '[' || c === '(') depth++;
    if (c === ']' || c === ')') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function parseLine(line: string, commentChars = ';#'): Parsed | null {
  let code = line;
  let comment: string | undefined;
  for (let i = 0, q = ''; i < line.length; i++) {
    const c = line[i] as string;
    if (q) {
      if (c === q) q = '';
    } else if (c === '"' || c === "'") q = c;
    else if (commentChars.includes(c) || line.startsWith('//', i)) {
      code = line.slice(0, i);
      comment = line.slice(i);
      break;
    }
  }
  let rest = code.trim();
  let label: string | undefined;
  const lm = /^([A-Za-z_.$@?][\w.$@?]*|\d+)\s*:(?!:)\s*/.exec(rest);
  if (lm) {
    label = lm[1];
    rest = rest.slice(lm[0].length);
  }
  if (!rest) return label || comment ? { label, prefixes: [], mnemonic: '', operands: [], comment } : null;
  const prefixes: string[] = [];
  let words = rest.split(/\s+/);
  while (words.length > 1 && PREFIXES.has((words[0] as string).toLowerCase()))
    prefixes.push((words.shift() as string).toLowerCase());
  rest = words.join(' ');
  const mm = /^([A-Za-z][\w.]*)\s*(.*)$/.exec(rest);
  if (!mm) return null;
  words = [];
  return {
    label,
    prefixes,
    mnemonic: (mm[1] as string).toLowerCase(),
    operands: splitOperands(mm[2] as string),
    comment,
  };
}

// ---------- Intel → AT&T -----------------------------------------------------

interface IntelMem {
  size?: number;
  seg?: string;
  base?: string;
  index?: string;
  scale?: string;
  disp: string[];
  rip: boolean;
}

function parseIntelMem(op: string): IntelMem | null {
  let s = op.trim();
  let size: number | undefined;
  const sm = /^(byte|word|dword|qword|tbyte|tword|xmmword|oword|ymmword|yword|zmmword|zword)\s+(?:ptr\s+)?/i.exec(s);
  if (sm) {
    size = PTR_SIZE[(sm[1] as string).toLowerCase()];
    s = s.slice(sm[0].length);
  }
  let seg: string | undefined;
  const segm = /^([cdefgs]s)\s*:\s*/i.exec(s);
  if (segm) {
    seg = (segm[1] as string).toLowerCase();
    s = s.slice(segm[0].length);
  }
  const bm = /^\[(.*)\]$/.exec(s.trim());
  if (!bm) return size !== undefined || seg ? null : null;
  let inner = (bm[1] as string).trim();
  let rip = false;
  const relm = /^(?:rel|abs)\s+/i.exec(inner);
  if (relm) {
    rip = /^rel/i.test(relm[0]);
    inner = inner.slice(relm[0].length);
  }
  const segIn = /^([cdefgs]s)\s*:\s*/i.exec(inner);
  if (segIn) {
    seg = (segIn[1] as string).toLowerCase();
    inner = inner.slice(segIn[0].length);
  }
  const m: IntelMem = { size, seg, disp: [], rip };
  // Tokenise into signed terms.
  const terms = inner.replace(/\s+/g, '').match(/[+-]?[^+-]+/g) ?? [];
  for (const raw of terms) {
    const sign = raw.startsWith('-') ? '-' : '';
    const t = raw.replace(/^[+-]/, '');
    const scaled = /^([a-z0-9]+)\*([1248])$|^([1248])\*([a-z0-9]+)$/i.exec(t);
    if (scaled && !sign) {
      m.index = (scaled[1] ?? scaled[4]) as string;
      m.scale = (scaled[2] ?? scaled[3]) as string;
    } else if (isRegister(t) && !sign) {
      if (t.toLowerCase() === 'rip') m.rip = true;
      else if (!m.base) m.base = t.toLowerCase();
      else if (!m.index) {
        m.index = t.toLowerCase();
        m.scale = '1';
      } else return null;
    } else m.disp.push(sign ? `-${t}` : m.disp.length ? `+${t}` : t);
  }
  return m;
}

function att(mnemonicIntel: string, operands: string[], isMnemonic?: (m: string) => boolean): string {
  let size: number | undefined;
  const isBranch = BRANCHES.test(mnemonicIntel);
  const out = operands.map((op) => {
    const reg = op.trim().toLowerCase();
    if (isRegister(reg)) {
      size ??= registerSize(reg);
      return isBranch ? `*%${reg}` : `%${reg.replace(/^st([0-7])$/, 'st($1)')}`;
    }
    const mem = parseIntelMem(op);
    if (mem) {
      if (mem.size && mem.size <= 64) size ??= mem.size;
      const disp = mem.disp.join('');
      const seg = mem.seg ? `%${mem.seg}:` : '';
      let s: string;
      if (mem.rip) s = `${disp || '0'}(%rip)`;
      else if (!mem.base && !mem.index) s = disp || '0';
      else s = `${disp}(${mem.base ? `%${mem.base}` : ''}${mem.index ? `,%${mem.index},${mem.scale}` : ''})`;
      return `${isBranch ? '*' : ''}${seg}${s}`;
    }
    // Immediate, or a symbol (branch target / bare symbol).
    const imm = op.replace(/^(?:offset|offset\s+flat:)\s*/i, '').trim();
    return isBranch ? imm : `$${imm}`;
  });
  let m = SPECIAL_I2A[mnemonicIntel] ?? mnemonicIntel;
  const mz = /^mov([sz])x(d)?$/.exec(mnemonicIntel);
  if (mz && operands.length === 2) {
    const dst = registerSize(operands[0] as string) ?? 64;
    const srcReg = registerSize(operands[1] as string);
    const srcMem = parseIntelMem(operands[1] as string)?.size;
    const src = srcReg ?? srcMem ?? (mz[2] ? 32 : 8);
    m = `mov${mz[1]}${SUFFIX[src]}${SUFFIX[dst]}`;
  } else if (size && !NO_SUFFIX.test(m) && !SPECIAL_I2A[mnemonicIntel] && (isMnemonic?.(m) ?? true)) {
    const hasMemOrImm = out.some((o) => !o.startsWith('%') && !o.startsWith('*%'));
    // Like GCC: suffix integer instructions; required whenever no register fixes the size.
    if (hasMemOrImm || out.length > 0) m += SUFFIX[size] ?? '';
  }
  return out.length ? `${m} ${out.reverse().join(', ')}` : m;
}

export function intelToAtt(line: string, isMnemonic?: (m: string) => boolean): string | null {
  const p = parseLine(line);
  if (!p) return null;
  if (!p.mnemonic) return line;
  const body = att(p.mnemonic, p.operands, isMnemonic);
  const pre = p.prefixes.length ? `${p.prefixes.join(' ')} ` : '';
  const label = p.label ? `${p.label}: ` : '';
  const comment = p.comment ? ` ${p.comment.replace(/^;/, '#')}` : '';
  return `${label}${pre}${body}${comment}`;
}

// ---------- AT&T → Intel -----------------------------------------------------

export type IntelFlavor = 'gas' | 'nasm';

function intelMemFromAtt(op: string, size: number | undefined, flavor: IntelFlavor): string | null {
  const m = /^(?:%([cdefgs]s):)?([^(]*)\((%\w+)?(?:,\s*(%\w+)?(?:,\s*(\d))?)?\)$/.exec(op.replace(/\s+/g, ''));
  const plain = /^(?:%([cdefgs]s):)?([\w.$+-]+)$/.exec(op.replace(/\s+/g, ''));
  if (!m && !plain) return null;
  const seg = (m?.[1] ?? plain?.[1]) as string | undefined;
  const disp = ((m ? m[2] : plain?.[2]) ?? '').trim();
  const base = m?.[3]?.slice(1);
  const index = m?.[4]?.slice(1);
  const scale = m?.[5] ?? (index ? '1' : undefined);
  const parts: string[] = [];
  if (base === 'rip') {
    const target = disp || '0';
    const inner = flavor === 'nasm' ? `rel ${target}` : `rip + ${target}`;
    parts.push(inner);
  } else {
    if (base) parts.push(base);
    if (index) parts.push(scale && scale !== '1' ? `${index}*${scale}` : index);
    if (disp && disp !== '0') parts.push(disp);
  }
  let inner = parts.join(' + ').replace(/\+ -/g, '- ');
  if (!inner) inner = disp || '0';
  const segPrefix = seg ? `${seg}:` : '';
  const sizeWord = size ? (flavor === 'nasm' ? NASM_PTR[size] : `${GAS_PTR[size]} ptr`) : '';
  return flavor === 'nasm'
    ? `${sizeWord ? `${sizeWord} ` : ''}[${segPrefix}${inner}]`
    : `${sizeWord ? `${sizeWord} ` : ''}${segPrefix}[${inner}]`;
}

export function attToIntel(
  line: string,
  isMnemonic?: (m: string) => boolean,
  flavor: IntelFlavor = 'gas',
): string | null {
  const p = parseLine(line, '#');
  if (!p) return null;
  if (!p.mnemonic) return line;
  let m = p.mnemonic;
  let size: number | undefined;
  const mz = /^mov([sz])([bwl])([wlq])$/.exec(m);
  if (SPECIAL_A2I[m]) m = SPECIAL_A2I[m] as string;
  else if (mz) {
    m = mz[1] === 's' && mz[2] === 'l' ? 'movsxd' : `mov${mz[1]}x`;
    size = SUFFIX_SIZE[mz[2] as string];
  } else if (!(isMnemonic?.(m) ?? false) && /[bwlq]$/.test(m) && m.length > 2) {
    const base = m.slice(0, -1);
    if (isMnemonic ? isMnemonic(base) : true) {
      size = SUFFIX_SIZE[m.slice(-1)];
      m = base;
    }
  }
  const isBranch = BRANCHES.test(m);
  const hasReg = p.operands.some((o) => /^%[a-z]/i.test(o.trim()) && !/^%[cdefgs]s:/i.test(o.trim()));
  const ops = p.operands.map((raw, i) => {
    let op = raw.trim();
    const indirect = op.startsWith('*');
    if (indirect) op = op.slice(1);
    if (/^%[a-z0-9()]+$/i.test(op)) return op.slice(1).replace(/^st\((\d)\)$/, 'st$1');
    if (op.startsWith('$')) return op.slice(1);
    if (isBranch && !indirect && !op.includes('(')) return op;
    // movz/movs take the size from the suffix for the *source* only.
    const memSize = mz
      ? i === 0
        ? size
        : undefined
      : hasReg && !indirect
        ? undefined
        : (size ?? (indirect ? 64 : undefined));
    return intelMemFromAtt(op, memSize, flavor) ?? op;
  });
  const pre = p.prefixes.length ? `${p.prefixes.join(' ')} ` : '';
  const label = p.label ? `${p.label}: ` : '';
  const comment = p.comment ? ` ${flavor === 'nasm' ? p.comment.replace(/^#/, ';') : p.comment}` : '';
  return `${label}${pre}${m}${ops.length ? ` ${ops.reverse().join(', ')}` : ''}${comment}`;
}

// ---------- whole files ------------------------------------------------------

export type GasSyntax = 'intel' | 'att';

/** Syntax in effect at `line` (0-based), following .intel_syntax/.att_syntax. */
export function syntaxAt(lines: readonly string[], line: number, initial: GasSyntax = 'att'): GasSyntax {
  let mode = initial;
  for (let i = 0; i <= line && i < lines.length; i++) {
    const l = (lines[i] as string).trim().toLowerCase();
    if (l.startsWith('.intel_syntax')) mode = 'intel';
    else if (l.startsWith('.att_syntax')) mode = 'att';
  }
  return mode;
}

/**
 * Convert a whole GAS file to `target` syntax. Directives, labels, comments and
 * blank lines pass through; the syntax directives are rewritten. Lines that
 * cannot be translated are kept and flagged.
 */
export function convertGasFile(
  text: string,
  target: GasSyntax,
  isMnemonic?: (m: string) => boolean,
  initial: GasSyntax = 'att',
): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  let mode = initial;
  let wroteDirective = false;
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    const lower = t.toLowerCase();
    if (lower.startsWith('.intel_syntax') || lower.startsWith('.att_syntax')) {
      mode = lower.startsWith('.intel') ? 'intel' : 'att';
      if (!wroteDirective) out.push(line.replace(t, target === 'intel' ? '.intel_syntax noprefix' : '.att_syntax'));
      wroteDirective = true;
      continue;
    }
    if (!t || t.startsWith('.') || t.startsWith('#') || t.startsWith('/') || mode === target) {
      out.push(line);
      continue;
    }
    const indent = /^\s*/.exec(line)?.[0] ?? '';
    const converted = mode === 'intel' ? intelToAtt(t, isMnemonic) : attToIntel(t, isMnemonic, 'gas');
    out.push(converted === null ? `${line} # opcode: could not translate` : indent + converted);
  }
  if (!wroteDirective && target === 'intel') out.unshift('.intel_syntax noprefix');
  return out.join(eol);
}
