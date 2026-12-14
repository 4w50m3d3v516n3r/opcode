/** The class refactorings (ADR-024): extract interface, superclass and
 * class, pull members up and push them down. What a class offers, the
 * checks of a choice, and the dialog session. */

import { createSignal } from 'solid-js';
import { mark, tr } from '../i18n/i18n.ts';

export interface ClassMember {
  name: string;
  kind: 'field' | 'method' | 'static' | 'constructor' | 'destructor' | 'type' | 'other';
  access: 'public' | 'protected' | 'private';
  signature: string;
  virtual: boolean;
  static: boolean;
}

export interface ClassDescription {
  name: string;
  qualifiedName: string;
  /** The member at the cursor, or -1. */
  at: number;
  members: ClassMember[];
  bases: { name: string; inProject: boolean }[];
}

export type ClassMode = 'extractInterface' | 'extractSuperclass' | 'extractClass' | 'pullUp' | 'pushDown';

/** class/plan's request. */
export interface ClassSpec {
  mode: ClassMode;
  members: number[];
  name?: string;
  base?: string;
  field?: string;
}

export const MODE_TITLES: Record<ClassMode, string> = {
  extractInterface: mark('Extract Interface'),
  extractSuperclass: mark('Extract Superclass'),
  extractClass: mark('Extract Class'),
  pullUp: mark('Pull Members Up'),
  pushDown: mark('Push Members Down'),
};

const IDENT = /^[A-Za-z_]\w*$/;

/** Whether `m` can take part in `mode`. */
export function offered(m: ClassMember, mode: ClassMode): boolean {
  if (m.kind !== 'field' && m.kind !== 'method' && m.kind !== 'static') return false;
  if (mode === 'extractInterface') return m.kind === 'method' && m.access === 'public';
  if (mode === 'extractClass') return (m.kind === 'field' || m.kind === 'method') && !m.virtual;
  return true;
}

/** The bases a member can be pulled up to. */
export const projectBases = (d: ClassDescription) => d.bases.filter((b) => b.inProject).map((b) => b.name);

/** The dialog's starting point: the member at the cursor, a name. */
export function draftFor(d: ClassDescription, mode: ClassMode): Required<ClassSpec> {
  const at = d.members[d.at];
  const name =
    mode === 'extractInterface'
      ? `I${d.name}`
      : mode === 'extractSuperclass'
        ? `${d.name}Base`
        : mode === 'extractClass'
          ? `${d.name}Part`
          : '';
  return {
    mode,
    members: at && offered(at, mode) ? [d.at] : [],
    name,
    base: projectBases(d)[0] ?? '',
    field: mode === 'extractClass' ? 'part' : '',
  };
}

/** What is wrong with the choice, or null. */
export function validateClassSpec(d: ClassDescription, s: ClassSpec): string | null {
  if (s.members.length === 0) return tr('Choose the members.');
  const names = new Set(d.members.map((m) => m.name));
  if (s.mode === 'extractInterface' || s.mode === 'extractSuperclass' || s.mode === 'extractClass') {
    const name = (s.name ?? '').trim();
    if (!IDENT.test(name)) return tr("'{0}' is not a class name.", name);
    if (name === d.name || names.has(name)) return tr("'{0}' already uses the name '{1}'.", d.name, name);
  }
  if (s.mode === 'extractClass') {
    const field = (s.field ?? '').trim();
    if (!IDENT.test(field)) return tr("'{0}' is not a name for the new data member.", field);
    if (names.has(field) || field === (s.name ?? '').trim()) return tr("'{0}' is taken.", field);
  }
  if (s.mode === 'pullUp' && projectBases(d).length === 0) return tr("'{0}' has no base class in the project.", d.name);
  return null;
}

export interface ClassSession {
  description: ClassDescription;
  mode: ClassMode;
  resolve: (spec: ClassSpec | undefined) => void;
}

const [session, setSession] = createSignal<ClassSession | null>(null);
export const classSession = session;

/** Show the dialog of `mode` for the class `d`; the choice, or undefined
 * when cancelled. */
export function openClassDialog(description: ClassDescription, mode: ClassMode): Promise<ClassSpec | undefined> {
  session()?.resolve(undefined);
  return new Promise((resolve) => {
    setSession({
      description,
      mode,
      resolve: (spec) => {
        setSession(null);
        if (!spec) return resolve(undefined);
        const out: ClassSpec = { mode: spec.mode, members: [...spec.members].sort((a, b) => a - b) };
        if (mode === 'extractInterface' || mode === 'extractSuperclass' || mode === 'extractClass')
          out.name = spec.name?.trim();
        if (mode === 'extractClass') out.field = spec.field?.trim();
        if (mode === 'pullUp') out.base = spec.base;
        resolve(out);
      },
    });
  });
}
