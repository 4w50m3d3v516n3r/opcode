import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AsmDocs, type Db, flagLines, formIn, mnemonicOfLine, type Reference, wordAt } from './db.ts';

const data = (f: string) => JSON.parse(readFileSync(join(import.meta.dirname, '../data', f), 'utf8'));
const docs = new AsmDocs(data('x86.json') as Db, data('descriptions.json'), data('reference.json') as Reference);

describe('opcode database', () => {
  it('covers base, SSE, AVX, AVX-512 and x87 instructions', () => {
    for (const m of [
      'mov',
      'add',
      'lea',
      'syscall',
      'movaps',
      'vaddps',
      'vpaddd',
      'kmovw',
      'fadd',
      'vfmadd231ps',
      'aesenc',
    ])
      expect(docs.db.instructions[m], m).toBeDefined();
    expect(docs.db.meta.count).toBeGreaterThan(1500);
  });

  it('has no description for a mnemonic that does not exist', () => {
    const known = new Set(Object.keys(docs.db.instructions).concat(Object.keys(docs.db.aliases)));
    const unknown = Object.keys(docs.descriptions).filter((k) => !k.startsWith('_') && !known.has(k) && k !== 'movabs');
    expect(unknown).toEqual([]);
  });

  it('records forms, flags and CPUID', () => {
    expect(docs.db.instructions.add?.o).toContain('r/m16/32/64, imm8');
    expect(docs.db.instructions.add?.fl?.m).toBe('of sf zf af pf cf');
    expect(docs.db.instructions.vaddps?.o).toContain('ymm, ymm, ymm/m256');
    expect(docs.db.cpuid.AVX512F_512?.[0]).toMatch(/CPUID\.\(EAX=07H,ECX=0\):EBX\[16\]/);
  });
});

describe('lookup', () => {
  it('resolves aliases and AT&T suffixes', () => {
    expect(docs.resolve('jne')).toEqual({ name: 'jne', canonical: 'jnz' });
    expect(docs.resolve('addl', 'att')).toEqual({ name: 'add', canonical: 'add', suffix: 'l' });
    expect(docs.resolve('addl', 'intel')).toBeNull();
    expect(docs.resolve('movzbl', 'att')?.canonical).toBe('movzx');
    expect(docs.resolve('movsd', 'att')?.canonical).toBe('movsd'); // not "movs" + d
  });

  it('renders hover docs with description, forms and flags', () => {
    const md = docs.instructionDoc('add', 'intel', false) as string;
    expect(md).toContain('**ADD**');
    expect(md).toContain('Adds the source');
    expect(md).toContain('add r/m8, imm8');
    expect(md).toContain('Writes: `OF`');
  });

  it('shows forms in AT&T operand order', () => {
    expect(formIn('add', 'r/m8, imm8', 'att')).toBe('add imm8, r/m8');
    expect(docs.instructionDoc('addq', 'att', false)).toContain('add imm8, r/m8');
  });

  it('documents registers, directives and the Win64 ABI', () => {
    expect(docs.registerDoc('%ecx')).toContain('1st integer argument');
    expect(docs.registerDoc('rbx')).toContain('non-volatile');
    expect(docs.registerDoc('ymm3')).toContain('256-bit');
    expect(docs.directiveDoc('.seh_pushreg', 'gas')).toContain('push of a non-volatile');
    expect(docs.directiveDoc('default', 'nasm')).toContain('RIP-relative');
    expect(docs.instructionDoc('call', 'intel', true)).toContain('shadow space');
  });

  it('falls back to a generated summary for undocumented instructions', () => {
    expect(docs.summary('vpternlogd')).toMatch(/instruction/);
  });
});

describe('line helpers', () => {
  it('finds the word under the cursor', () => {
    expect(wordAt('  mov %rax, %rbx', 9)?.word).toBe('%rax');
    expect(wordAt('  mov rax, rbx', 3)?.word).toBe('mov');
  });
  it('finds the mnemonic after labels and prefixes', () => {
    expect(mnemonicOfLine('loop: lock xadd [rax], ecx ; c', 'nasm')).toBe('xadd');
    expect(mnemonicOfLine('    .globl main', 'gas')).toBeNull();
    expect(mnemonicOfLine('  ret # done', 'gas')).toBe('ret');
  });
  it('formats flags', () => {
    expect(flagLines({ t: 'zf', m: 'of cf' })).toEqual(['Reads: `ZF`', 'Writes: `OF` `CF`']);
  });
});
