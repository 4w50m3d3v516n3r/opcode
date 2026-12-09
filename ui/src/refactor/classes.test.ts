import { describe, expect, it } from 'vitest';
import { type ClassDescription, draftFor, offered, validateClassSpec } from './classes.ts';

const circle: ClassDescription = {
  name: 'Circle',
  qualifiedName: 'Circle',
  at: 1,
  members: [
    {
      name: 'Circle',
      kind: 'constructor',
      access: 'public',
      signature: 'Circle(double)',
      virtual: false,
      static: false,
    },
    { name: 'area', kind: 'method', access: 'public', signature: 'double area() const', virtual: false, static: false },
    { name: 'r_', kind: 'field', access: 'private', signature: 'double r_', virtual: false, static: false },
  ],
  bases: [],
};

describe('class refactorings', () => {
  it('offers what each refactoring can move', () => {
    expect(circle.members.map((m) => offered(m, 'extractInterface'))).toEqual([false, true, false]);
    expect(circle.members.map((m) => offered(m, 'extractClass'))).toEqual([false, true, true]);
  });

  it('starts from the member at the cursor and a name', () => {
    expect(draftFor(circle, 'extractInterface')).toMatchObject({ members: [1], name: 'ICircle' });
    expect(draftFor({ ...circle, at: 0 }, 'pushDown').members).toEqual([]);
  });

  it('checks the names and the members', () => {
    expect(validateClassSpec(circle, { mode: 'extractInterface', members: [1], name: 'Shape' })).toBeNull();
    expect(validateClassSpec(circle, { mode: 'extractInterface', members: [], name: 'Shape' })).toBe(
      'Choose the members.',
    );
    expect(validateClassSpec(circle, { mode: 'extractSuperclass', members: [2], name: 'area' })).toBe(
      "'Circle' already uses the name 'area'.",
    );
    expect(validateClassSpec(circle, { mode: 'extractClass', members: [2], name: 'Radius', field: 'Radius' })).toBe(
      "'Radius' is taken.",
    );
    expect(validateClassSpec(circle, { mode: 'pullUp', members: [1] })).toBe(
      "'Circle' has no base class in the project.",
    );
  });
});
