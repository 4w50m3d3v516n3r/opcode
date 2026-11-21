import { describe, expect, it } from 'vitest';
import { attToIntel, convertGasFile, intelToAtt, parseLine, splitOperands, syntaxAt } from './translate.ts';

const known = new Set([
  'mov',
  'add',
  'lea',
  'push',
  'pop',
  'call',
  'ret',
  'cmp',
  'jnz',
  'imul',
  'xor',
  'inc',
  'sub',
  'movsd',
  'and',
  'jmp',
]);
const isMnemonic = (m: string) => known.has(m);

describe('parsing', () => {
  it('splits operands at top level only', () => {
    expect(splitOperands('rax, qword ptr [rbx+rcx*8], 4')).toEqual(['rax', 'qword ptr [rbx+rcx*8]', '4']);
    expect(splitOperands('8(%rbx,%rcx,4), %eax')).toEqual(['8(%rbx,%rcx,4)', '%eax']);
  });
  it('parses labels, prefixes and comments', () => {
    expect(parseLine('loop1: lock add [rax], 1 ; atomic')).toEqual({
      label: 'loop1',
      prefixes: ['lock'],
      mnemonic: 'add',
      operands: ['[rax]', '1'],
      comment: '; atomic',
    });
  });
});

describe('Intel → AT&T', () => {
  const cases: [string, string][] = [
    ['mov rax, rbx', 'movq %rbx, %rax'],
    ['mov eax, 1', 'movl $1, %eax'],
    ['mov qword ptr [rbp-8], 0', 'movq $0, -8(%rbp)'],
    ['mov qword [rbp-8], 0', 'movq $0, -8(%rbp)'],
    ['lea rax, [rbx+rcx*8+16]', 'leaq 16(%rbx,%rcx,8), %rax'],
    ['mov eax, [rip+counter]', 'movl counter(%rip), %eax'],
    ['mov eax, [rel counter]', 'movl counter(%rip), %eax'],
    ['mov rax, fs:[0x30]', 'movq %fs:0x30, %rax'],
    ['call printf', 'call printf'],
    ['call rax', 'call *%rax'],
    ['jmp qword ptr [rax+8]', 'jmp *8(%rax)'],
    ['imul eax, ebx, 5', 'imull $5, %ebx, %eax'],
    ['movzx eax, byte ptr [rdi]', 'movzbl (%rdi), %eax'],
    ['movsxd rax, ecx', 'movslq %ecx, %rax'],
    ['cdqe', 'cltq'],
    ['ret', 'ret'],
    ['vaddps ymm0, ymm1, ymm2', 'vaddps %ymm2, %ymm1, %ymm0'],
    ['movsd xmm0, qword ptr [rax]', 'movsd (%rax), %xmm0'],
    ['lock inc dword ptr [rcx]', 'lock incl (%rcx)'],
    ['push rbp', 'pushq %rbp'],
  ];
  it.each(cases)('%s', (intel, expected) => {
    expect(intelToAtt(intel, isMnemonic)).toBe(expected);
  });
  it('keeps labels and converts comments', () => {
    expect(intelToAtt('top: xor eax, eax ; zero', isMnemonic)).toBe('top: xorl %eax, %eax # zero');
  });
});

describe('AT&T → Intel', () => {
  const cases: [string, string][] = [
    ['movq %rbx, %rax', 'mov rax, rbx'],
    ['movl $1, %eax', 'mov eax, 1'],
    ['movq $0, -8(%rbp)', 'mov qword ptr [rbp - 8], 0'],
    ['leaq 16(%rbx,%rcx,8), %rax', 'lea rax, [rbx + rcx*8 + 16]'],
    ['movl counter(%rip), %eax', 'mov eax, [rip + counter]'],
    ['call *%rax', 'call rax'],
    ['jmp *8(%rax)', 'jmp qword ptr [rax + 8]'],
    ['movzbl (%rdi), %eax', 'movzx eax, byte ptr [rdi]'],
    ['movslq %ecx, %rax', 'movsxd rax, ecx'],
    ['cltq', 'cdqe'],
    ['vaddps %ymm2, %ymm1, %ymm0', 'vaddps ymm0, ymm1, ymm2'],
    ['addl $5, (%rax)', 'add dword ptr [rax], 5'],
    ['movsd (%rax), %xmm0', 'movsd xmm0, [rax]'],
  ];
  it.each(cases)('%s', (a, expected) => {
    expect(attToIntel(a, isMnemonic)).toBe(expected);
  });
  it('produces NASM flavour', () => {
    expect(attToIntel('movl counter(%rip), %eax', isMnemonic, 'nasm')).toBe('mov eax, [rel counter]');
    expect(attToIntel('movq $0, -8(%rbp)', isMnemonic, 'nasm')).toBe('mov qword [rbp - 8], 0');
  });
  it('round-trips through both directions', () => {
    for (const src of ['add rax, rbx', 'mov dword ptr [rbx + rcx*4 + 8], 7', 'sub rsp, 40']) {
      const back = attToIntel(intelToAtt(src, isMnemonic) as string, isMnemonic);
      expect(back?.replace(/\s+/g, '')).toBe(src.replace(/\s+/g, ''));
    }
  });
});

describe('files', () => {
  const src = ['  .text', '  .globl main', 'main:', '  pushq %rbp', '  movq %rsp, %rbp  # frame', '  ret'].join('\n');
  it('tracks the syntax mode', () => {
    const lines = ['.intel_syntax noprefix', 'mov eax, 1', '.att_syntax', 'movl $1, %eax'];
    expect(syntaxAt(lines, 1)).toBe('intel');
    expect(syntaxAt(lines, 3)).toBe('att');
    expect(syntaxAt(lines, 0, 'att')).toBe('intel');
  });
  it('converts a whole file to Intel and back', () => {
    const intel = convertGasFile(src, 'intel', isMnemonic);
    expect(intel.split('\n')).toEqual([
      '.intel_syntax noprefix',
      '  .text',
      '  .globl main',
      'main:',
      '  push rbp',
      '  mov rbp, rsp # frame',
      '  ret',
    ]);
    const att = convertGasFile(intel, 'att', isMnemonic);
    expect(att.split('\n')[4]).toBe('  pushq %rbp');
    expect(att.split('\n')[0]).toBe('.att_syntax');
  });
  it('flags lines it cannot translate', () => {
    expect(convertGasFile('  movl $1, %eax\n  @@@', 'intel', isMnemonic)).toContain('could not translate');
  });
});
