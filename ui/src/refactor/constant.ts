/** Replace Literal with Constant (ADR-025): the forms by language, the
 * checks of the name, and the dialog session. */

import { createSignal } from 'solid-js';
import { tr } from '../i18n/i18n.ts';

export type ConstantForm = 'constexpr' | 'static const' | 'define' | 'enum';
export type ConstantScope = 'this' | 'function' | 'file';

export interface ConstantSpec {
  name: string;
  form: ConstantForm;
  scope: ConstantScope;
}

/** The forms offered for `path`, the default first. A header can be either
 * language: the engine refuses a form the file is not compiled for. */
export function formsFor(path: string): ConstantForm[] {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (ext === 'c') return ['static const', 'define', 'enum', 'constexpr'];
  if (ext === 'h') return ['static const', 'constexpr', 'define', 'enum'];
  return ['constexpr', 'static const', 'define'];
}

/** C names constants in capitals; C++ (here) with a k. */
export const defaultConstantName = (path: string) => (/\.[ch]$/i.test(path) ? 'VALUE' : 'kValue');

/** The literal under the cursor: a number, a character or a string. */
export function literalAt(line: string, column: number): string | null {
  const re = /u8?R?"(?:[^"\\]|\\.)*"|[uUL]?R?"(?:[^"\\]|\\.)*"|[uUL]?'(?:[^'\\]|\\.)+'|\.?\d(?:[eEpP][+-]|[\w.'])*/g;
  for (const m of line.matchAll(re)) {
    const start = m.index ?? 0;
    if (column >= start && column <= start + m[0].length) return m[0];
  }
  return null;
}

const IDENT = /^[A-Za-z_]\w*$/;

/** What is wrong with the spec, or null. */
export function validateConstant(s: ConstantSpec): string | null {
  const name = s.name.trim();
  if (!IDENT.test(name)) return tr("'{0}' is not a name for a constant.", name);
  return null;
}

export interface ConstantSession {
  path: string;
  literal: string;
  resolve: (spec: ConstantSpec | undefined) => void;
}

const [session, setSession] = createSignal<ConstantSession | null>(null);
export const constantSession = session;

/** Show the dialog for the literal `literal` in `path`. */
export function openConstantDialog(path: string, literal: string): Promise<ConstantSpec | undefined> {
  session()?.resolve(undefined);
  return new Promise((resolve) => {
    setSession({
      path,
      literal,
      resolve: (spec) => {
        setSession(null);
        resolve(spec && { ...spec, name: spec.name.trim() });
      },
    });
  });
}
