// Builds the asm-docs opcode database and the mnemonic lists used by the
// NASM/GAS grammars from Intel XED's datafiles (Apache-2.0; ADR-005).
//
//   node scripts/build-opcode-db.mjs [--xed <path-to-xed-checkout>]
//
// Without --xed, the pinned XED commit is cloned into .cache/xed.
// Outputs (committed, regenerated only when the pin changes):
//   plugins/asm-docs/data/x86.json
//   plugins/asm-docs/data/XED-NOTICE.txt
//   plugins/lang-nasm/grammars/nasm.json, plugins/lang-gas/grammars/gas.json
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const XED_REPO = 'https://github.com/intelxed/xed';
export const XED_COMMIT = '0bcb6237345c5066726dcc08b3d87928df3b5b26';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---------- parsing ----------------------------------------------------------

/** Split a datafile into `{ ... }` records containing an ICLASS. */
export function parseRecords(text) {
  const records = [];
  let cur = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    if (line === '{') {
      cur = { forms: [] };
      continue;
    }
    if (line === '}') {
      if (cur?.ICLASS) records.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    const m = /^([A-Z_]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, key, value] = m;
    if (key === 'PATTERN') cur.forms.push({ pattern: value });
    else if (key === 'OPERANDS') {
      const last = cur.forms.at(-1);
      if (last && last.operands === undefined) last.operands = value;
      else cur.forms.push({ operands: value });
    } else if (key === 'IFORM') {
      const last = cur.forms.at(-1);
      if (last) last.iform = value;
    } else cur[key] = value;
  }
  return records;
}

const VISIBILITY = new Set(['EXPL', 'IMPL', 'SUPP', 'ECOND']);
const ACTIONS = new Set(['r', 'w', 'rw', 'cw', 'rcw', 'crw', 'cr']);

/** Parse one OPERANDS token, e.g. `REG0=GPRv_R():w` or `MEM0:r:dq:f32`. */
export function parseOperand(tok) {
  const [head, ...fields] = tok.split(':');
  const [name, value] = head.includes('=') ? head.split('=') : [head, undefined];
  const op = { name, value: value?.replace(/\(\)$/, ''), action: undefined, vis: 'EXPL', width: undefined };
  for (const f of fields) {
    if (!op.action && ACTIONS.has(f)) op.action = f;
    else if (VISIBILITY.has(f)) op.vis = f;
    else if (!op.width && /^[a-z0-9]+$/.test(f) && !/^(f|i|u|bf|b)\d+$|^int$|^uint$|^struct$|^var$/.test(f))
      op.width = f;
    else if (!op.etype) op.etype = f;
  }
  return op;
}

const SIZE = {
  b: '8',
  w: '16',
  d: '32',
  q: '64',
  v: '16/32/64',
  z: '16/32',
  y: '32/64',
  dq: '128',
  qq: '256',
  ss: '32',
  sd: '64',
};
const X87_MEM = {
  mem32real: 'm32fp',
  m64real: 'm64fp',
  mem80real: 'm80fp',
  mem16int: 'm16int',
  mem32int: 'm32int',
  m64int: 'm64int',
  mem80dec: 'm80bcd',
  mem14: 'm14/28byte',
  mem28: 'm14/28byte',
  mem94: 'm94/108byte',
  mem108: 'm94/108byte',
  mfpxenv: 'm512byte',
  mxsave: 'mem',
  mprefetch: 'm8',
};
const VEC_MEM = { xmm: 'm128', ymm: 'm256', zmm: 'm512' };

function regName(nt) {
  // _SB = register encoded in the opcode byte (B0+r, B8+r, 50+r, …).
  const base = nt.replace(/(_R3|_N3|_B3|_SB|_SE|_R|_B|_N|3)$/, '');
  const map = {
    GPRv: 'r16/32/64',
    GPRz: 'r16/32',
    GPRy: 'r32/64',
    GPR8: 'r8',
    GPR16: 'r16',
    GPR32: 'r32',
    GPR64: 'r64',
    VGPR32: 'r32',
    VGPR64: 'r64',
    VGPRy: 'r32/64',
    A_GPR: 'r',
    XMM: 'xmm',
    YMM: 'ymm',
    ZMM: 'zmm',
    MASK: 'k',
    MMX: 'mm',
    TMM: 'tmm',
    X87: 'st(i)',
    BND: 'bnd',
    SEG: 'sreg',
    SEG_MOV: 'sreg',
    CR: 'cr',
    DR: 'dr',
    OrAX: 'rAX',
    OrDX: 'rDX',
    OrBX: 'rBX',
    OrCX: 'rCX',
    ArAX: 'rAX',
  };
  return map[base];
}

/** Render one encoding form's operands in Intel order, or null to skip. */
export function renderForm(operandsText) {
  const ops = operandsText.trim().split(/\s+/).map(parseOperand);
  const out = [];
  const vecRegs = ops.map((o) => (o.value ? regName(o.value) : undefined)).filter((r) => r in VEC_MEM);
  const widestVec = vecRegs.includes('zmm') ? 'zmm' : vecRegs.includes('ymm') ? 'ymm' : vecRegs[0];
  for (const op of ops) {
    if (op.vis === 'SUPP') continue;
    let r;
    if (/^REG\d$/.test(op.name)) {
      if (op.value?.startsWith('XED_REG_')) r = op.value.slice(8).toLowerCase();
      else if (op.value === 'MASK1' || op.value === 'MASKNOT0') {
        if (out.length) out[out.length - 1] += ' {k}';
        continue;
      } else r = regName(op.value ?? '');
      if (!r) continue;
    } else if (/^MEM\d$/.test(op.name)) {
      const s = SIZE[op.width];
      if (s) r = `m${s}`;
      else if (X87_MEM[op.width]) r = X87_MEM[op.width];
      else if (widestVec && /^(vv|zd|zq|zb|zw|zu?\w+|zf\d+|zbf16|zi\d+|pd|ps|x)$/.test(op.width ?? ''))
        r = VEC_MEM[widestVec];
      else r = 'm';
    } else if (op.name === 'AGEN') r = 'm';
    else if (/^IMM\d$/.test(op.name)) r = `imm${SIZE[op.width] ?? '8'}`;
    else if (op.name === 'RELBR') r = op.width === 'b' ? 'rel8' : 'rel32';
    else if (op.name === 'PTR') r = 'ptr16:16/32';
    else continue;
    out.push(r);
  }
  return out;
}

/**
 * Merge forms that differ only by a register vs memory operand into r/m forms
 * (`r8, r8` + `r8, m8` → `r8, r/m8`). A register form may take part in
 * several merges (opcodes 00 and 02 give `r/m8, r8` and `r8, r/m8`).
 * Keeps first-seen order; drops operand-less forms when others exist.
 */
export function mergeForms(forms) {
  const keyOf = (f) => f.join(', ');
  const set = new Map();
  for (const f of forms) if (!set.has(keyOf(f))) set.set(keyOf(f), f);
  const regsFor = (mem) => {
    const vec = Object.entries(VEC_MEM)
      .filter(([, m]) => m === mem)
      .map(([r]) => r);
    if (vec.length) return vec;
    if (!/^m\d+(?:\/\d+)*$/.test(mem)) return [];
    // Scalar SSE and MMX operands also pair with memory: xmm/m32, mm/m64.
    const extra = { m16: ['xmm'], m32: ['xmm', 'mm'], m64: ['xmm', 'mm'] }[mem] ?? [];
    return [`r${mem.slice(1)}`, ...extra];
  };
  // constituent form key → merged form keys it takes part in
  const derived = new Map();
  const link = (k, mk) => derived.set(k, [...(derived.get(k) ?? []), mk]);
  for (const f of set.values()) {
    f.forEach((op, i) => {
      for (const reg of regsFor(op)) {
        const r = [...f];
        r[i] = reg;
        if (!set.has(keyOf(r))) continue;
        const m = [...f];
        m[i] = reg.startsWith('r') ? `r/${op}` : `${reg}/${op}`;
        link(keyOf(f), keyOf(m));
        link(keyOf(r), keyOf(m));
      }
    });
  }
  const result = [];
  for (const k of set.keys()) {
    const merged = derived.get(k);
    if (merged) result.push(...merged);
    else result.push(k);
  }
  const unique = [...new Set(result)];
  const nonEmpty = unique.filter((k) => k !== '');
  return nonEmpty.length ? nonEmpty : unique;
}

// Condition-code synonyms: XED names one canonical form (JNZ); assemblers accept all.
const CC_SYNONYMS = {
  z: ['e'],
  nz: ['ne'],
  b: ['c', 'nae'],
  nb: ['nc', 'ae'],
  be: ['na'],
  nbe: ['a'],
  l: ['nge'],
  nl: ['ge'],
  le: ['ng'],
  nle: ['g'],
  p: ['pe'],
  np: ['po'],
};
// Other synonyms assemblers accept where XED has one name.
const EXTRA_ALIASES = { sal: 'shl', retn: 'ret', xlatb: 'xlat', wait: 'fwait' };

export function aliasesFor(instructions) {
  const out = {};
  for (const [a, t] of Object.entries(EXTRA_ALIASES)) if (instructions[t] && !instructions[a]) out[a] = t;
  for (const prefix of ['j', 'cmov', 'set']) {
    for (const [cc, syns] of Object.entries(CC_SYNONYMS)) {
      if (!instructions[prefix + cc]) continue;
      for (const s of syns) if (!instructions[prefix + s]) out[prefix + s] = prefix + cc;
    }
  }
  return out;
}

export function parseFlags(text) {
  const out = { t: new Set(), m: new Set(), 0: new Set(), 1: new Set(), u: new Set() };
  for (const m of (text ?? '').matchAll(/([a-z0-9]+)-(tst|mod|0|1|u|pop|ah)\b/g)) {
    const [, flag, act] = m;
    const k = act === 'tst' ? 't' : act === 'mod' || act === 'pop' || act === 'ah' ? 'm' : act;
    out[k].add(flag);
  }
  const ORDER = ['of', 'sf', 'zf', 'af', 'pf', 'cf', 'df', 'if', 'tf', 'ac', 'rf', 'vm', 'nt', 'id'];
  const sort = (s) => [...s].sort((a, b) => ((ORDER.indexOf(a) + 99) % 99) - ((ORDER.indexOf(b) + 99) % 99));
  const res = {};
  for (const [k, s] of Object.entries(out)) if (s.size) res[k] = sort(s).join(' ');
  return Object.keys(res).length ? res : undefined;
}

export function mnemonicOf(rec) {
  let m = (rec.DISASM_INTEL ?? rec.DISASM ?? rec.ICLASS).toLowerCase().trim().split(/\s+/)[0];
  m = m.replace(/^(rep|repe|repne)_/, '').replace(/_(lock|far|xmm|near)$/, '');
  return m;
}

const FAMILY_OVERRIDE = { lea: 'data', nop: 'data', xchg: 'data', bswap: 'data', movbe: 'data' };
const SIMD_EXT =
  /^(SSE|SSE2|SSE3|SSSE3|SSE4|SSE4A|AVX|AVX2|AVX512|AVX10|MMX|3DNOW|AES|VAES|SHA|PCLMULQDQ|VPCLMULQDQ|FMA|FMA4|F16C|GFNI|XOP|AMX|X87|KEYLOCKER|AVX_VNNI|AVX_IFMA|AVXVNNI|AVX512EVEX|AVX512VEX)/;
export function familyOf(rec) {
  const cat = rec.CATEGORY ?? '';
  const ext = rec.EXTENSION ?? '';
  if (['COND_BR', 'UNCOND_BR', 'CALL', 'RET', 'SYSCALL', 'SYSRET', 'INTERRUPT', 'SYSTEM_CALL'].includes(cat))
    return 'control';
  if (SIMD_EXT.test(ext) || /^(AVX|SSE|MMX|X87|FMA|VFMA|AES|SHA|KMASK)/.test(cat)) return 'simd';
  if (
    [
      'SYSTEM',
      'IO',
      'IOSTRINGOP',
      'SEGOP',
      'MISC',
      'VTX',
      'SGX',
      'CET',
      'XSAVE',
      'MPX',
      'PCONFIG',
      'TDX',
      'RDRAND',
      'RDSEED',
    ].includes(cat)
  )
    return 'system';
  if (['DATAXFER', 'PUSH', 'POP', 'STRINGOP', 'CMOV', 'NOP', 'CONVERT', 'WIDENOP', 'MOVBE'].includes(cat))
    return 'data';
  return 'arith';
}

export function parseCpuid(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const m = /^XED_ISA_SET_([A-Z0-9_]+)\s*:\s*(.+)$/.exec(raw.replace(/#.*$/, '').trim());
    if (!m) continue;
    out[m[1]] = m[2]
      .trim()
      .split(/\s+/)
      .filter((t) => t.split('.').length === 5) // "N/A" for base ISA sets
      .map((t) => {
        const [name, leaf, sub, reg, bit] = t.split('.');
        const l = Number.parseInt(leaf, 16) || Number(leaf);
        const leafHex = `${l.toString(16).toUpperCase().padStart(2, '0')}H`;
        return `CPUID.(EAX=${leafHex},ECX=${sub}):${reg.toUpperCase()}[${bit}] ${name.toUpperCase()}`;
      });
  }
  return out;
}

// ---------- build ------------------------------------------------------------

function listTxt(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (/^knc|^knl$|^future-knc/i.test(name)) continue; // Knights Corner/Landing: not general x86-64
      out.push(...listTxt(p));
    } else if (name.endsWith('.txt')) out.push(p);
  }
  return out;
}

export function buildDb(xedDir) {
  const data = join(xedDir, 'datafiles');
  const instr = {};
  const cpuid = {};
  for (const file of listTxt(data)) {
    const text = readFileSync(file, 'utf8');
    if (/cpuid/.test(file)) Object.assign(cpuid, parseCpuid(text));
    if (!text.includes('ICLASS')) continue;
    for (const rec of parseRecords(text)) {
      if (rec.REAL_OPCODE === 'N') continue;
      const m = mnemonicOf(rec);
      if (!/^[a-z][a-z0-9]*$/.test(m)) continue;
      // APX (EVEX-promoted) records duplicate classic instructions; classic
      // metadata wins and their forms are listed after the classic ones.
      const apx = /^APX/.test(rec.EXTENSION ?? '') || rec.CATEGORY === 'APX';
      const e = (instr[m] ??= {
        f: undefined,
        c: undefined,
        e: new Set(),
        s: new Set(),
        forms: [],
        apxForms: [],
        fl: undefined,
        meta: 'none',
      });
      if (e.meta === 'none' || (e.meta === 'apx' && !apx)) {
        e.f = FAMILY_OVERRIDE[m] ?? familyOf(rec);
        e.c = rec.CATEGORY;
        e.fl = rec.FLAGS ? parseFlags(rec.FLAGS) : e.fl;
        e.meta = apx ? 'apx' : 'classic';
      }
      if (rec.EXTENSION) e.e.add(rec.EXTENSION);
      e.s.add(rec.ISA_SET ?? rec.EXTENSION);
      for (const f of rec.forms)
        if (f.operands !== undefined) (apx ? e.apxForms : e.forms).push(renderForm(f.operands));
    }
  }
  const out = {};
  for (const m of Object.keys(instr).sort()) {
    const e = instr[m];
    // Classic ISA sets first, APX (EVEX-promoted) last.
    const isa = [...e.s]
      .filter(Boolean)
      .sort((a, b) => Number(/^APX/.test(a)) - Number(/^APX/.test(b)) || a.localeCompare(b));
    out[m] = {
      f: e.f,
      c: e.c,
      e: [...e.e].sort(),
      s: isa,
      o: mergeForms(e.forms),
      ...(e.apxForms.length ? { apx: mergeForms(e.apxForms).filter((f) => !mergeForms(e.forms).includes(f)) } : {}),
      ...(e.fl ? { fl: e.fl } : {}),
    };
  }
  return { instructions: out, cpuid, aliases: aliasesFor(out) };
}

function main() {
  const args = process.argv.slice(2);
  let xed = args[args.indexOf('--xed') + 1];
  if (!args.includes('--xed')) {
    xed = join(repo, '.cache', 'xed');
    if (!existsSync(join(xed, 'datafiles'))) {
      mkdirSync(dirname(xed), { recursive: true });
      execFileSync('git', ['clone', '--quiet', XED_REPO, xed], { stdio: 'inherit' });
    }
    execFileSync('git', ['-C', xed, 'checkout', '--quiet', XED_COMMIT], { stdio: 'inherit' });
  }
  const { instructions, cpuid, aliases } = buildDb(xed);
  const isaUsed = new Set(Object.values(instructions).flatMap((i) => i.s));
  const db = {
    meta: {
      source: `${XED_REPO} @ ${XED_COMMIT}`,
      license: 'Apache-2.0 (derived from Intel XED datafiles; see XED-NOTICE.txt)',
      count: Object.keys(instructions).length,
    },
    cpuid: Object.fromEntries(Object.entries(cpuid).filter(([k]) => isaUsed.has(k))),
    aliases,
    instructions,
  };
  const outDir = join(repo, 'plugins/asm-docs/data');
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'x86.json'), JSON.stringify(db));
  writeFileSync(
    join(outDir, 'XED-NOTICE.txt'),
    `This data is derived from the Intel X86 Encoder Decoder (XED) datafiles,\n${XED_REPO} at commit ${XED_COMMIT},\nCopyright (c) Intel Corporation, licensed under the Apache License, Version 2.0.\nYou may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0\n\nModifications: instruction records were reduced to mnemonic, category,\nextension, ISA set, affected flags, CPUID requirements and Intel-syntax operand forms.\n`,
  );
  const fam = { data: [], arith: [], control: [], simd: [], system: [] };
  for (const [m, i] of Object.entries(instructions)) fam[i.f].push(m);
  for (const [alias, target] of Object.entries(aliases)) fam[instructions[target].f].push(alias);
  for (const lang of ['nasm', 'gas']) {
    const tpl = JSON.parse(readFileSync(join(repo, `scripts/grammars/${lang}.template.json`), 'utf8'));
    for (const [k, list] of Object.entries(fam)) tpl[`mn_${k}`] = list;
    if (lang === 'gas') {
      // AT&T size suffixes (addl, movq, callq): colour the base mnemonic and the suffix separately.
      const rules = ['data', 'arith', 'control', 'system'].map((k) => [
        `(${fam[k].filter((m) => m.length > 1).join('|')})([bwlqst])\\b`,
        [`mnemonic.${k}`, { token: 'sizeSuffix', next: '@pop' }],
      ]);
      const st = tpl.tokenizer.attSuffix;
      st.splice(st.indexOf('@@att_suffix_rules_pop'), 1, ...rules);
    }
    const target = join(repo, `plugins/lang-${lang}/grammars/${lang}.json`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify(tpl, null, 1)}\n`);
  }
  console.log(`${db.meta.count} mnemonics → ${relative(repo, join(outDir, 'x86.json'))}`);
  console.log(
    Object.entries(fam)
      .map(([k, v]) => `${k}: ${v.length}`)
      .join(', '),
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
