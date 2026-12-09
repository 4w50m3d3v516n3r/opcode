/** Change Signature (ADR-023): the dialog's rows, their checks, the
 * signature they make, and the dialog session. */
import { createSignal } from 'solid-js';
import type { SignatureDescription, SignatureSpec } from './api.ts';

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
  if (!draft.returnType.trim()) return 'Give the return type.';
  const names = new Set<string>();
  let defaulted: Row | null = null;
  for (const r of draft.rows) {
    const name = r.name.trim();
    const unnamed = r.from !== undefined && d.parameters[r.from]?.name === '' && name === '';
    if (!unnamed && !IDENT.test(name)) return `'${name}' is not a parameter name.`;
    if (name && names.has(name)) return `Two parameters are named '${name}'.`;
    names.add(name);
    if (!r.type.trim()) return `Give the type of '${name}'.`;
    const hasDefault = r.def.trim() !== '';
    if (hasDefault && d.language === 'c') return `C has no default arguments ('${name}').`;
    if (defaulted && !hasDefault)
      return `'${name}' needs a default: it follows '${defaulted.name.trim()}', which has one.`;
    if (hasDefault) defaulted = r;
    if (r.from === undefined) {
      if (r.value === 'default' && !hasDefault) return `'${name}' is new: give it a default, or a value for the calls.`;
      if (r.value === 'literal' && !r.literal.trim()) return `Give the value of '${name}' at the calls.`;
    }
  }
  if (!changed(d, draft)) return 'Change the signature first.';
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
