/** Encapsulate Field (ADR-024): the names of the getter, the setter and the
 * field, their checks, and the dialog session. */

import { createSignal } from 'solid-js';
import { tr } from '../i18n/i18n.ts';

export interface FieldNames {
  getter: string;
  /** Empty: no setter. */
  setter: string;
  field: string;
}

const IDENT = /^[A-Za-z_]\w*$/;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** `count_` and `m_count` keep their name and get `count()`; `x` becomes
 * `x_` with `x()` and `setX()`. */
export function fieldNamesOf(name: string): FieldNames {
  const base = name.endsWith('_') ? name.slice(0, -1) : name.startsWith('m_') ? name.slice(2) : null;
  if (base && IDENT.test(base)) return { getter: base, setter: `set${cap(base)}`, field: name };
  return { getter: name, setter: `set${cap(name)}`, field: `${name}_` };
}

/** What is wrong with the names, or null. */
export function validateFieldNames(n: FieldNames): string | null {
  const getter = n.getter.trim();
  const setter = n.setter.trim();
  const field = n.field.trim();
  if (!IDENT.test(getter)) return tr("'{0}' is not a name for the getter.", getter);
  if (setter && !IDENT.test(setter)) return tr("'{0}' is not a name for the setter.", setter);
  if (!IDENT.test(field)) return tr("'{0}' is not a name for the field.", field);
  if (getter === field || setter === field || getter === setter)
    return tr('The getter, the setter and the field need three different names.');
  return null;
}

export interface FieldSession {
  name: string;
  resolve: (names: FieldNames | undefined) => void;
}

const [session, setSession] = createSignal<FieldSession | null>(null);
export const fieldSession = session;

/** Show the Encapsulate Field dialog for the field `name`; the names, or
 * undefined when cancelled. */
export function openFieldDialog(name: string): Promise<FieldNames | undefined> {
  session()?.resolve(undefined);
  return new Promise((resolve) => {
    setSession({
      name,
      resolve: (names) => {
        setSession(null);
        resolve(names && { getter: names.getter.trim(), setter: names.setter.trim(), field: names.field.trim() });
      },
    });
  });
}
