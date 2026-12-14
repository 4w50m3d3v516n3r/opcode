/** Change Signature (ADR-023): the dialog's rows, their checks, the
 * signature they make, and the dialog session. */

import { createSignal } from 'solid-js';
import { tr } from '../i18n/i18n.ts';
import type { ParameterObjectSpec, SignatureDescription, SignatureSpec } from './api.ts';

export interface Row {
  /** The old parameter's index; absent for a new one. */
  from?: number;
  name: string;
  type: string;
  def: string;
  /** A new parameter's value at the existing calls. */
  value: 'default' | 'literal' | 'todo';
  literal: string;
}

export interface Draft {
  rows: Row[];
  returnType: string;
  isConst: boolean;
  isNoexcept: boolean;
  nodiscard: boolean;
}

const IDENT = /^[A-Za-z_]\w*$/;

export function draftOf(d: SignatureDescription): Draft {
  return {
    rows: d.parameters.map((p, i) => ({
      from: i,
      name: p.name,
      type: p.type,
      def: p.default,
      value: 'default',
      literal: '',
    })),
    returnType: d.returnType,
    isConst: d.const,
    isNoexcept: d.noexcept,
    nodiscard: d.nodiscard,
  };
}

const squeeze = (s: string) => s.replace(/\s+/g, '');

/** Whether the draft differs from the described signature. */
export function changed(d: SignatureDescription, draft: Draft): boolean {
  if (draft.rows.length !== d.parameters.length) return true;
  if (squeeze(draft.returnType) !== squeeze(d.returnType)) return true;
  if (draft.isConst !== d.const || draft.isNoexcept !== d.noexcept || draft.nodiscard !== d.nodiscard) return true;
  return draft.rows.some((r, i) => {
    const old = d.parameters[i];
    return (
      r.from !== i ||
      !old ||
      r.name.trim() !== old.name ||
      squeeze(r.type) !== squeeze(old.type) ||
      r.def.trim() !== old.default.trim()
    );
  });
}

/** What is wrong with the draft, or null. */
export function validate(d: SignatureDescription, draft: Draft): string | null {
  if (!draft.returnType.trim()) return tr('Give the return type.');
  const names = new Set<string>();
  let defaulted: Row | null = null;
  for (const r of draft.rows) {
    const name = r.name.trim();
    const unnamed = r.from !== undefined && d.parameters[r.from]?.name === '' && name === '';
    if (!unnamed && !IDENT.test(name)) return tr("'{0}' is not a parameter name.", name);
    if (name && names.has(name)) return tr("Two parameters are named '{0}'.", name);
    names.add(name);
    if (!r.type.trim()) return tr("Give the type of '{0}'.", name);
    const hasDefault = r.def.trim() !== '';
    if (hasDefault && d.language === 'c') return tr("C has no default arguments ('{0}').", name);
    if (defaulted && !hasDefault)
      return tr("'{0}' needs a default: it follows '{1}', which has one.", name, defaulted.name.trim());
    if (hasDefault) defaulted = r;
    if (r.from === undefined) {
      if (r.value === 'default' && !hasDefault)
        return tr("'{0}' is new: give it a default, or a value for the calls.", name);
      if (r.value === 'literal' && !r.literal.trim()) return tr("Give the value of '{0}' at the calls.", name);
    }
  }
  if (!changed(d, draft)) return tr('Change the signature first.');
  return null;
}

/** `type name`, with the name inside function pointer and array types. */
export function compose(type: string, name: string): string {
  const t = type.trim();
  if (!name) return t;
  for (const hole of ['(*)', '(&)']) {
    const at = t.indexOf(hole);
    if (at >= 0) return `${t.slice(0, at + 2)}${name}${t.slice(at + 2)}`;
  }
  const br = t.indexOf('[');
  if (br >= 0) return `${t.slice(0, br).trimEnd()} ${name}${t.slice(br)}`;
  if (/[*&]$/.test(t)) return /\s[*&]+$/.test(t) ? `${t}${name}` : `${t} ${name}`;
  return `${t} ${name}`;
}

/** The signature as it will read. */
export function preview(d: SignatureDescription, draft: Draft): string {
  const params = draft.rows.map((r) => {
    const def = r.def.trim();
    return compose(r.type, r.name.trim()) + (def ? ` = ${def}` : '');
  });
  if (d.variadic) params.push('...');
  const head = draft.nodiscard ? '[[nodiscard]] ' : '';
  const tail = (draft.isConst ? ' const' : '') + (draft.isNoexcept ? ' noexcept' : '');
  return `${head}${draft.returnType.trim()} ${d.name}(${params.join(', ')})${tail}`;
}

/** The request for signature/plan. */
export function specOf(d: SignatureDescription, draft: Draft): SignatureSpec {
  const spec: SignatureSpec = {
    parameters: draft.rows.map((r) => {
      const p: SignatureSpec['parameters'][number] = { name: r.name.trim(), type: r.type.trim() };
      if (r.from !== undefined) p.from = r.from;
      if (r.def.trim()) p.default = r.def.trim();
      if (r.from === undefined)
        p.value = r.value === 'literal' ? { kind: 'literal', text: r.literal.trim() } : { kind: r.value };
      return p;
    }),
  };
  if (squeeze(draft.returnType) !== squeeze(d.returnType)) spec.returnType = draft.returnType.trim();
  if (draft.isConst !== d.const) spec.const = draft.isConst;
  if (draft.isNoexcept !== d.noexcept) spec.noexcept = draft.isNoexcept;
  if (draft.nodiscard !== d.nodiscard) spec.nodiscard = draft.nodiscard;
  return spec;
}

/** An open dialog: the signature it edits, and how it ends. */
export interface SignatureSession {
  description: SignatureDescription;
  resolve: (spec: SignatureSpec | undefined) => void;
}

const [session, setSession] = createSignal<SignatureSession | null>(null);
export const signatureSession = session;

/** Show the Change Signature dialog; the new signature, or undefined when
 * cancelled. */
export function openSignatureDialog(description: SignatureDescription): Promise<SignatureSpec | undefined> {
  session()?.resolve(undefined);
  return new Promise((resolve) => {
    setSession({
      description,
      resolve: (spec) => {
        setSession(null);
        resolve(spec);
      },
    });
  });
}

/** Introduce Parameter Object (ADR-023): which parameters go into the
 * struct, its name, and the new parameter's name. */
export interface ObjectDraft {
  members: boolean[];
  type: string;
  name: string;
}

export function objectDraftOf(d: SignatureDescription): ObjectDraft {
  const base = d.name.charAt(0).toUpperCase() + d.name.slice(1);
  return { members: d.parameters.map(() => false), type: `${base}Args`, name: 'args' };
}

/** What is wrong with the draft, or null. */
export function validateObject(d: SignatureDescription, draft: ObjectDraft): string | null {
  const chosen = d.parameters.filter((_, i) => draft.members[i]);
  if (!chosen.length) return tr('Choose the parameters that go into the struct.');
  const unnamed = chosen.find((p) => !p.name);
  if (unnamed) return tr('A parameter without a name cannot go into the struct; name it first.');
  if (!IDENT.test(draft.type.trim())) return tr("'{0}' is not a name for the struct.", draft.type.trim());
  const name = draft.name.trim();
  if (!IDENT.test(name)) return tr("'{0}' is not a parameter name.", name);
  if (d.parameters.some((p, i) => !draft.members[i] && p.name === name))
    return tr("'{0}' already has a parameter named '{1}'.", d.name, name);
  return null;
}

/** The struct and the signature as they will read (by const reference in
 * C++; the engine passes it by value when a body changes a member). */
export function objectPreview(d: SignatureDescription, draft: ObjectDraft): { struct: string; signature: string } {
  const type = draft.type.trim();
  const ref = d.language === 'c' ? `struct ${type}` : type;
  const members = d.parameters
    .filter((_, i) => draft.members[i])
    .map((p) => `${compose(p.type, p.name)}${p.default && d.language !== 'c' ? ` = ${p.default}` : ''};`);
  const params: string[] = [];
  let placed = false;
  d.parameters.forEach((p, i) => {
    if (!draft.members[i]) {
      params.push(compose(p.type, p.name) + (p.default ? ` = ${p.default}` : ''));
    } else if (!placed) {
      placed = true;
      params.push(compose(d.language === 'c' ? ref : `const ${ref} &`, draft.name.trim()));
    }
  });
  if (d.variadic) params.push('...');
  return {
    struct: `struct ${type} { ${members.join(' ')} };`,
    signature: `${d.returnType} ${d.name}(${params.join(', ')})`,
  };
}

/** The request for signature/plan. */
export function objectSpec(draft: ObjectDraft): ParameterObjectSpec {
  return {
    parameterObject: {
      type: draft.type.trim(),
      name: draft.name.trim(),
      members: draft.members.flatMap((on, i) => (on ? [i] : [])),
    },
  };
}

export interface ObjectSession {
  description: SignatureDescription;
  resolve: (spec: ParameterObjectSpec | undefined) => void;
}

const [objectSession, setObjectSession] = createSignal<ObjectSession | null>(null);
export const parameterObjectSession = objectSession;

/** Show the Introduce Parameter Object dialog; the request, or undefined
 * when cancelled. */
export function openParameterObjectDialog(description: SignatureDescription): Promise<ParameterObjectSpec | undefined> {
  objectSession()?.resolve(undefined);
  return new Promise((resolve) => {
    setObjectSession({
      description,
      resolve: (spec) => {
        setObjectSession(null);
        resolve(spec);
      },
    });
  });
}
