import { describe, expect, it } from 'vitest';
import { suggestVariableName } from './names.ts';

describe('suggestVariableName', () => {
  it('takes the last name of a call or member chain', () => {
    expect(suggestVariableName('getTotal()')).toBe('total');
    expect(suggestVariableName('v.size()')).toBe('size');
    expect(suggestVariableName('cfg->isEnabled()')).toBe('enabled');
    expect(suggestVariableName('get_count(a, b)')).toBe('count');
    expect(suggestVariableName('order.items[i].price')).toBe('price');
    expect(suggestVariableName('std::max(a, b)')).toBe('max');
    expect(suggestVariableName('s.count')).toBe('count');
  });

  it('keeps names that only start like a prefix', () => {
    expect(suggestVariableName('island()')).toBe('island');
    expect(suggestVariableName('hash(x)')).toBe('hash');
  });

  it('falls back to value for operators, plain names and keywords', () => {
    expect(suggestVariableName('price * quantity')).toBe('value');
    expect(suggestVariableName('total')).toBe('value');
    expect(suggestVariableName('a.b + c.d()')).toBe('value');
    expect(suggestVariableName('x.delete()')).toBe('value');
    expect(suggestVariableName('"text"')).toBe('value');
  });
});
