/** Typed wrappers for the refactoring IPC (core/opcode-app/src/refactor.rs, ADR-017). */

import { invoke } from '@tauri-apps/api/core';
import type { LspPosition, LspRange } from '../lsp/client.ts';
import type { ClassDescription, ClassSpec } from './classes.ts';
import type { ConstantSpec } from './constant.ts';

export type Confidence = 'safe' | 'needsReview' | 'unsafe';
export type Level = 'parse' | 'build' | 'test';

export interface Note {
  code: string;
  message: string;
  path: string | null;
}

export interface PlanEdit {
  id: number;
  range: LspRange;
  newText: string;
  /** Why the edit is flagged (in a macro body, an inactive #if branch, …). */
  label?: string;
}

export interface FileChange {
  path: string;
  origin: 'buffer' | 'disk';
  /** null: the file does not exist before (created) / after (deleted). */
  before: string | null;
  after: string | null;
  renamedFrom: string | null;
  edits: PlanEdit[];
}

export interface RefactorPlan {
  id: number;
  kind: string;
  title: string;
  source: 'clangd' | 'engine' | 'ai';
  params: unknown;
  steps: string[];
  atomic: boolean;
  files: FileChange[];
  warnings: Note[];
  blockers: Note[];
  confidence: Confidence;
  verification: Level;
  checked: boolean;
  selected: number[] | null;
  /** Flagged or comment edits: leaving them out does not make the plan partial. */
  optional: number[];
}

export interface RenameOptions {
  overloads: boolean;
  comments: boolean;
  strings: boolean;
}

export interface RenameRequest extends RenameOptions {
  file: string;
  position: { line: number; character: number };
  newName: string;
  /** Candidate files (clangd's references). */
  files: string[];
}

export interface PlanRequest {
  kind: string;
  title: string;
  source: 'clangd' | 'engine' | 'ai';
  params?: unknown;
  steps?: string[];
  atomic?: boolean;
  warnings?: Note[];
}

export interface Outcome {
  buffers: { path: string; text: string }[];
  written: string[];
  removed: string[];
  /** Renamed files: an editor open on `from` opens `to`. */
  moved?: { from: string; to: string }[];
}

export interface Applied {
  title: string;
  outcome: Outcome;
}

export interface History {
  undo: string | null;
  redo: string | null;
  entries: string[];
  undoPaths: string[];
  redoPaths: string[];
}

export interface Buffer {
  path: string;
  text: string;
}

export interface EngineStatus {
  installed: boolean;
  status?: { running: boolean; disabled: boolean; starts: number; llvmVersion: string | null };
  stderr?: string[];
}

/** A function's signature as signature/describe gives it (ADR-023). */
export interface SignatureDescription {
  name: string;
  qualifiedName: string;
  language: 'c' | 'c++';
  returnType: string;
  /** `constPointer`: the type with `const` added, when no definition writes
   * through the pointer (ADR-025). */
  parameters: { name: string; type: string; default: string; constPointer?: string | null }[];
  variadic: boolean;
  /** A member function that is not static: it can be const. */
  member: boolean;
  static: boolean;
  const: boolean;
  noexcept: boolean;
  nodiscard: boolean;
  virtual: boolean;
  /** Itself and every function it overrides or that overrides it. */
  functions: { name: string; path: string; line: number }[];
  calls: number;
}

/** How a new parameter is passed at the existing calls. */
export type CallValue = { kind: 'default' } | { kind: 'literal'; text: string } | { kind: 'todo' };

/** The new signature for signature/plan. */
export interface SignatureSpec {
  parameters: { from?: number; name: string; type: string; default?: string; value?: CallValue }[];
  returnType?: string;
  const?: boolean;
  noexcept?: boolean;
  nodiscard?: boolean;
  /** Make a member function static (ADR-024); only true is offered. */
  static?: boolean;
  /** Only pointer parameters gain const (ADR-025): names the plan. */
  constPointers?: boolean;
}

/** Member ↔ free function (ADR-024): signature/plan in that mode. */
export type ConvertSpec = { toFree: true; self?: string } | { toMember: true };

/** Introduce parameter object: signature/plan with the chosen parameters
 * (old indices) in a new struct `type`, passed as `name`. */
export interface ParameterObjectSpec {
  parameterObject: { type: string; name: string; members: number[] };
}

export const refactorApi = {
  plan: (request: PlanRequest, edit: unknown, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_plan', { request, edit, buffers }),
  select: (id: number, selected: number[] | null) => invoke<RefactorPlan>('refactor_select', { id, selected }),
  check: (id: number, buffers: Buffer[]) => invoke<RefactorPlan>('refactor_check', { id, buffers }),
  /** Rename through the engine; rejects with 'no-engine' when it is not installed. */
  rename: (request: RenameRequest, buffers: Buffer[]) => invoke<RefactorPlan>('refactor_rename', { request, buffers }),
  /** Safe delete of the symbol at `position`; rejects with 'no-engine'. */
  delete: (file: string, position: { line: number; character: number }, files: string[], buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_delete', { file, position, files, buffers }),
  /** Extract the selection to a variable; rejects with 'no-engine' or the reason. */
  extractVariable: (file: string, range: LspRange, newName: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_extract_variable', { file, range, newName, buffers }),
  /** Extract the selected statements to a function; rejects with 'no-engine' or the reason. */
  extractFunction: (file: string, range: LspRange, newName: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_extract_function', { file, range, newName, buffers }),
  inline: (file: string, position: LspPosition, all: boolean, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_inline', { file, position, all, buffers }),
  moveDefinition: (file: string, position: LspPosition, to: 'source' | 'header', buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_move_definition', { file, position, to, buffers }),
  moveToFile: (file: string, position: LspPosition, target: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_move_to_file', { file, position, target, buffers }),
  /** The signature of the function at `position` (ADR-023); rejects with 'no-engine' or the reason. */
  describeSignature: (file: string, position: LspPosition, name: string, buffers: Buffer[]) =>
    invoke<SignatureDescription>('refactor_describe_signature', { file, position, name, buffers }),
  changeSignature: (
    file: string,
    position: LspPosition,
    name: string,
    signature: SignatureSpec | ParameterObjectSpec | ConvertSpec,
    buffers: Buffer[],
  ) => invoke<RefactorPlan>('refactor_change_signature', { file, position, name, signature, buffers }),
  /** Make the definitions of `file` no other file uses static (ADR-025). */
  makeFileLocal: (file: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_make_file_local', { file, buffers }),
  /** Move the struct at `position` to its source; the header keeps a declaration (ADR-025). */
  opaqueStruct: (file: string, position: LspPosition, name: string, create: boolean, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_opaque_struct', { file, position, name, create, buffers }),
  /** Convert the macro `name` to a constant of `form` or a function (ADR-025). */
  convertMacro: (
    file: string,
    position: LspPosition,
    name: string,
    to: 'constant' | 'function',
    form: string | null,
    buffers: Buffer[],
  ) => invoke<RefactorPlan>('refactor_convert_macro', { file, position, name, to, form, buffers }),
  /** Replace the literal at `position` with a named constant (ADR-025). */
  introduceConstant: (file: string, position: LspPosition, spec: ConstantSpec, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_introduce_constant', { file, position, ...spec, buffers }),
  /** The class at `position` and its members (ADR-024). */
  describeClass: (file: string, position: LspPosition, name: string, buffers: Buffer[]) =>
    invoke<ClassDescription>('refactor_describe_class', { file, position, name, buffers }),
  /** A class refactoring (ADR-024); `search`: the class and the moved members' names. */
  classPlan: (file: string, position: LspPosition, search: string[], spec: ClassSpec, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_class_plan', { file, position, search, spec, buffers }),
  /** Encapsulate the data member at `position` (ADR-024); `setter` empty: none. */
  encapsulateField: (
    file: string,
    position: LspPosition,
    name: string,
    names: { getter: string; setter: string; field: string },
    buffers: Buffer[],
  ) => invoke<RefactorPlan>('refactor_encapsulate_field', { file, position, name, ...names, buffers }),
  moveToNamespace: (file: string, position: LspPosition, name: string, namespace: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_move_to_namespace', { file, position, name, namespace, buffers }),
  createMatching: (file: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_create_matching', { file, buffers }),
  /** Rename or move a C/C++ file with its includes; rejects with 'no-engine'. */
  renameFile: (from: string, to: string, buffers: Buffer[]) =>
    invoke<RefactorPlan>('refactor_rename_file', { from, to, buffers }),
  stale: (id: number, buffers: Buffer[]) => invoke<string[]>('refactor_stale', { id, buffers }),
  discard: (id: number) => invoke<void>('refactor_discard', { id }),
  apply: (id: number, buffers: Buffer[]) => invoke<Applied>('refactor_apply', { id, buffers }),
  undo: (buffers: Buffer[]) => invoke<Applied | null>('refactor_undo', { buffers }),
  redo: (buffers: Buffer[]) => invoke<Applied | null>('refactor_redo', { buffers }),
  history: () => invoke<History>('refactor_history'),
  engineStatus: () => invoke<EngineStatus>('refactor_engine_status'),
  /** Uncommitted files in the workspace's git work tree (null: no git). */
  gitUncommitted: () => invoke<number | null>('refactor_git_uncommitted'),
  gitCheckpoint: (kind: 'stash' | 'commit', message: string) =>
    invoke<string>('refactor_git_checkpoint', { kind, message }),
  engineRestart: () => invoke<void>('refactor_engine_restart'),
};
