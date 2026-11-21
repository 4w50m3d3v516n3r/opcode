import { describe, expect, it } from 'vitest';
import {
  aliasesFor,
  mergeForms,
  parseCpuid,
  parseFlags,
  parseOperand,
  parseRecords,
  renderForm,
} from './build-opcode-db.mjs';

describe('XED parsing', () => {
  it('parses records with several pattern/operand pairs', () => {
    const recs = parseRecords(`
{
ICLASS    : ADD
CATEGORY  : BINARY
EXTENSION : BASE
FLAGS     : MUST [ of-mod cf-mod ]
PATTERN   : 0x00 MOD[mm] MOD!=3
OPERANDS  : MEM0:rw:b REG0=GPR8_R():r
PATTERN   : 0x00 MOD[0b11] MOD=3
OPERANDS  : REG0=GPR8_B():rw REG1=GPR8_R():r
IFORM     : ADD_GPR8_GPR8_00
}`);
    expect(recs).toHaveLength(1);
    expect(recs[0].forms).toHaveLength(2);
    expect(recs[0].forms[1].iform).toBe('ADD_GPR8_GPR8_00');
  });

  it('parses operand fields in any order', () => {
    expect(parseOperand('REG0=XMM_R():w:dq:f32')).toMatchObject({
      name: 'REG0',
      value: 'XMM_R',
      action: 'w',
      width: 'dq',
    });
    expect(parseOperand('REG2=XED_REG_X87STATUS:w:SUPP')).toMatchObject({ vis: 'SUPP' });
  });

  it('renders Intel operand forms, skipping suppressed operands', () => {
    expect(renderForm('REG0=XED_REG_AL:rw:IMPL IMM0:r:b')).toEqual(['al', 'imm8']);
    expect(renderForm('REG0=XMM_R3():w:dq:f32 REG1=MASK1():r:mskw REG2=XMM_N3():r:dq MEM0:r:vv:f32')).toEqual([
      'xmm {k}',
      'xmm',
      'm128',
    ]);
    expect(renderForm('REG0=XED_REG_RSP:rw:SUPP RELBR:r:z')).toEqual(['rel32']);
    // Register encoded in the opcode byte (mov r32, imm32 = B8+r).
    expect(renderForm('REG0=GPRv_SB():w IMM0:r:v')).toEqual(['r16/32/64', 'imm16/32/64']);
  });

  it('merges register and memory forms (including multi-size and scalar SSE)', () => {
    expect(
      mergeForms([
        ['r8', 'r8'],
        ['m8', 'r8'],
        ['r8', 'm8'],
      ]),
    ).toEqual(['r/m8, r8', 'r8, r/m8']);
    expect(
      mergeForms([
        ['m16/32/64', 'imm8'],
        ['r16/32/64', 'imm8'],
      ]),
    ).toEqual(['r/m16/32/64, imm8']);
    expect(
      mergeForms([
        ['xmm', 'm32'],
        ['xmm', 'xmm'],
      ]),
    ).toEqual(['xmm, xmm/m32']);
    expect(
      mergeForms([
        ['ymm {k}', 'm256'],
        ['ymm {k}', 'ymm'],
      ]),
    ).toEqual(['ymm {k}, ymm/m256']);
    expect(mergeForms([[], ['cs']])).toEqual(['cs']);
  });

  it('parses CPUID bits and skips N/A', () => {
    expect(parseCpuid('XED_ISA_SET_I86: N/A\nXED_ISA_SET_AVX2: avx2.7.0.ebx.5')).toEqual({
      I86: [],
      AVX2: ['CPUID.(EAX=07H,ECX=0):EBX[5] AVX2'],
    });
  });

  it('parses flag actions', () => {
    expect(parseFlags('MUST [ of-mod sf-u zf-tst cf-0 df-1 ]')).toEqual({
      t: 'zf',
      m: 'of',
      0: 'cf',
      1: 'df',
      u: 'sf',
    });
  });

  it('derives condition-code and extra aliases', () => {
    const a = aliasesFor({ jnz: {}, cmovb: {}, setnle: {}, shl: {} });
    expect(a).toMatchObject({ jne: 'jnz', cmovc: 'cmovb', cmovnae: 'cmovb', setg: 'setnle', sal: 'shl' });
  });
});
