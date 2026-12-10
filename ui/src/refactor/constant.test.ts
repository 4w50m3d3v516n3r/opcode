import { describe, expect, it } from 'vitest';
import { defaultConstantName, formsFor, literalAt, validateConstant } from './constant.ts';

describe('replace literal with constant', () => {
  it('offers the forms of the language, the default first', () => {
    expect(formsFor('/p/main.cpp')[0]).toBe('constexpr');
    expect(formsFor('/p/main.c')).toEqual(['static const', 'define', 'enum', 'constexpr']);
    expect(formsFor('/p/api.h')).toContain('enum');
    expect(formsFor('/p/api.hpp')).not.toContain('enum');
  });

  it('names and checks', () => {
    expect(defaultConstantName('a.c')).toBe('VALUE');
    expect(defaultConstantName('a.cpp')).toBe('kValue');
    expect(validateConstant({ name: 'kMax', form: 'constexpr', scope: 'file' })).toBeNull();
    expect(validateConstant({ name: '2x', form: 'constexpr', scope: 'file' })).toBe(
      "'2x' is not a name for a constant.",
    );
  });

  it('finds the literal under the cursor', () => {
    const line = '  x = 0x1Fu + 3.5e-2f * f("a \\"b\\"", \'\\n\');';
    expect(literalAt(line, line.indexOf('0x1F') + 1)).toBe('0x1Fu');
    expect(literalAt(line, line.indexOf('3.5'))).toBe('3.5e-2f');
    expect(literalAt(line, line.indexOf('"a'))).toBe('"a \\"b\\""');
    expect(literalAt(line, line.indexOf("'") + 1)).toBe("'\\n'");
    expect(literalAt(line, 2)).toBeNull();
  });
});
