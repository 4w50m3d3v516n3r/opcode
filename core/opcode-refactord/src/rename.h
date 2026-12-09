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

} // namespace opcode
