// rename/plan (ADR-019): every occurrence of a symbol across the candidate
// files and every configuration, macro and inactive-branch flags, and the
// clash check on the renamed text.
#pragma once

#include "engine.h"

namespace opcode {

/// Params: `{file, offset, newName, files: [path], configs: [name],
/// overlays: [{path, text}], overloads, comments, strings, driver}`. Without
/// configurations, files are parsed with `driver` (the toolchain's g++). `offset` is a
/// byte offset into `file` (its overlay text when it has one).
///
/// Result: `{symbol: {name, newName, kind, declarations: [path]},
/// edits: [{path, offset, length, newText, kind, selected}],
/// notes: [{code, severity, message, path, offset}],
/// parses: [{config, file, ok, errors}]}`. Edit kinds: code, macroArg,
/// macroBody, inactive, unresolved, macroDefinition, comment, string.
llvm::Expected<llvm::json::Value> planRename(Engine &engine, const llvm::json::Object &params,
                                             const std::atomic<bool> &cancelled);

/// delete/plan (safe delete): the symbol at the cursor is deleted when
/// nothing uses it. Params as for planRename without newName and the
/// options. Uses outside its own declarations (references, overrides,
/// specializations, members defined outside a class, and names in inactive
/// branches, dependent names or macro definitions that may be uses) are
/// `used` / `maybeUsed` blockers with their places, and no edits. Otherwise
/// every declaration and the definition are deleted with their whole lines
/// and the comment directly above; errors the deletion would add are
/// `newError` warnings. A declaration that cannot be deleted alone (an
/// enumerator, a parameter, one of several names in one declaration, a
/// friend, written by a macro, an initializer with side effects) is an
/// `undeletable` blocker. Result as for planRename (newName is "").
llvm::Expected<llvm::json::Value> planDelete(Engine &engine, const llvm::json::Object &params,
                                             const std::atomic<bool> &cancelled);

/// inline/plan on a type alias (`{file, offset, files?, configs?, driver?,
/// overlays?}`, from planInline): every use, with its qualifier, becomes the
/// aliased type as written, and every declaration is deleted (for
/// `typedef struct S {…} T;` only "typedef" and "T"). Fails with the reason
/// for alias templates, dependent, cv-qualified, pointer, reference, array,
/// function and unnamed types, several names in one declaration, a macro,
/// and different types in different configurations. Notes: `macro` and
/// `maybeUsed` (uses not rewritten), `clash` (a replaced place names another
/// type), `compile` with `newError`.
llvm::Expected<llvm::json::Value> planInlineType(Engine &engine, const llvm::json::Object &params,
                                                 const std::atomic<bool> &cancelled);

} // namespace opcode
