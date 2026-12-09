import { describe, expect, it } from 'vitest';
import type { SignatureDescription } from './api.ts';
import { changed, compose, draftOf, preview, specOf, validate } from './signature.ts';

const scale: SignatureDescription = {
  name: 'scale',
  qualifiedName: 'scale',
  language: 'c++',
  returnType: 'int',
  parameters: [
    { name: 'value', type: 'int', default: '' },
    { name: 'factor', type: 'int', default: '2' },
  ],
  variadic: false,
  member: false,
  const: false,
  noexcept: false,
  nodiscard: false,
  virtual: false,
  functions: [{ name: 'scale', path: 'C:\\p\\geometry.h', line: 4 }],
  calls: 3,
};

describe('change signature dialog', () => {
  it('starts unchanged and refuses to preview that', () => {
    const d = draftOf(scale);
    expect(changed(scale, d)).toBe(false);
    expect(validate(scale, d)).toBe('Change the signature first.');
  });

  it('reorders, renames and adds a parameter', () => {
    const d = draftOf(scale);
    const [a, b] = d.rows;
    d.rows = [{ ...(b as (typeof d.rows)[number]) }, { ...(a as (typeof d.rows)[number]), name: 'amount' }];
    // A default may not be followed by a parameter without one.
    expect(validate(scale, d)).toBe("'amount' needs a default: it follows 'factor', which has one.");
    d.rows[0] = { ...(d.rows[0] as (typeof d.rows)[number]), def: '' };
    d.rows.push({ name: 'offset', type: 'int', def: '0', value: 'default', literal: '' });
    expect(validate(scale, d)).toBeNull();
    expect(preview(scale, d)).toBe('int scale(int factor, int amount, int offset = 0)');
    expect(specOf(scale, d)).toEqual({
      parameters: [
        { from: 1, name: 'factor', type: 'int' },
        { from: 0, name: 'amount', type: 'int' },
        { name: 'offset', type: 'int', default: '0', value: { kind: 'default' } },
      ],
    });
  });

  it('needs a value at the calls for a new parameter without a default', () => {
    const d = draftOf(scale);
    d.rows.push({ name: 'mode', type: 'int', def: '', value: 'default', literal: '' });
    d.rows[1] = { ...(d.rows[1] as (typeof d.rows)[number]), def: '' };
    expect(validate(scale, d)).toBe("'mode' is new: give it a default, or a value for the calls.");
    (d.rows[2] as (typeof d.rows)[number]).value = 'literal';
    expect(validate(scale, d)).toBe("Give the value of 'mode' at the calls.");
    (d.rows[2] as (typeof d.rows)[number]).literal = '3';
    expect(validate(scale, d)).toBeNull();
    expect(specOf(scale, d).parameters[2]).toEqual({
      name: 'mode',
      type: 'int',
      value: { kind: 'literal', text: '3' },
    });
  });

  it('checks names, and that C has no defaults', () => {
    const d = draftOf(scale);
    (d.rows[0] as (typeof d.rows)[number]).name = 'factor';
    expect(validate(scale, d)).toBe("Two parameters are named 'factor'.");
    (d.rows[0] as (typeof d.rows)[number]).name = '2x';
    expect(validate(scale, d)).toBe("'2x' is not a parameter name.");
    const c = { ...scale, language: 'c' as const };
    expect(validate(c, draftOf(c))).toBe("C has no default arguments ('factor').");
  });

  it('writes the qualifiers and return type only when they change', () => {
    const d = { ...draftOf(scale), returnType: 'long', isNoexcept: true, nodiscard: true };
    expect(preview(scale, d)).toBe('[[nodiscard]] long scale(int value, int factor = 2) noexcept');
    const spec = specOf(scale, d);
    expect(spec.returnType).toBe('long');
    expect(spec.noexcept).toBe(true);
    expect(spec.const).toBeUndefined();
  });

  it('puts names inside pointer and array types', () => {
    expect(compose('int (*)(int)', 'cb')).toBe('int (*cb)(int)');
    expect(compose('int[3]', 'a')).toBe('int a[3]');
    expect(compose('char *', 's')).toBe('char *s');
    expect(compose('char*', 's')).toBe('char* s');
    expect(compose('const std::string &', 'text')).toBe('const std::string &text');
  });
});
