// includes/rename (R1): the #include directives to change when a file is
// renamed or moved, found by preprocessing the candidate files in every
// configuration.
#pragma once

#include "engine.h"

namespace opcode {

/// Params: `{from, to, files: [path], configs: [name], overlays: [{path,
/// text}], driver}`. `files` are the candidates (the files that mention the
/// old file name); `from` is always preprocessed too.
///
/// Every directive that resolves to `from` is respelled to reach `to`: through
/// the same search directory when `to` is under it, else relative to the
/// including file (a <...> include then becomes "..."). When the file moves
/// to another folder, its own includes found relative to its old folder are
/// respelled too. Directives in inactive #if branches are offered unchecked.
///
/// Result: `{edits: [{path, offset, length, newText, kind, selected}],
/// notes: [{code, severity, message, path, offset}],
/// parses: [{config, file, ok, errors}]}`; kinds: code, inactive. Edits in
/// `from` are given for `from` (its text before the move).
llvm::Expected<llvm::json::Value> planIncludesRename(Engine &engine, const llvm::json::Object &params,
                                                     const std::atomic<bool> &cancelled);

} // namespace opcode
