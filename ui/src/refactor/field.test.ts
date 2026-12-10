import { describe, expect, it } from 'vitest';
import { fieldNamesOf, validateFieldNames } from './field.ts';

describe('encapsulate field names', () => {
  it('renames a plain field and keeps a marked one', () => {
    expect(fieldNamesOf('balance')).toEqual({ getter: 'balance', setter: 'setBalance', field: 'balance_' });
    expect(fieldNamesOf('count_')).toEqual({ getter: 'count', setter: 'setCount', field: 'count_' });
    expect(fieldNamesOf('m_size')).toEqual({ getter: 'size', setter: 'setSize', field: 'm_size' });
  });

  it('needs three different names; the setter may be left out', () => {
    expect(validateFieldNames({ getter: 'x', setter: 'setX', field: 'x_' })).toBeNull();
    expect(validateFieldNames({ getter: 'x', setter: '', field: 'x_' })).toBeNull();
    expect(validateFieldNames({ getter: 'x', setter: 'setX', field: 'x' })).toBe(
      'The getter, the setter and the field need three different names.',
    );
    expect(validateFieldNames({ getter: 'get x', setter: '', field: 'x_' })).toBe(
      "'get x' is not a name for the getter.",
    );
  });
});
