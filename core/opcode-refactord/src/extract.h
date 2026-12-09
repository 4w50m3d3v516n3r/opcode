// Extract variable: the engine's own implementation (R1), with the user's
// name, the other occurrences of the expression, and checks clangd's tweak
// does not make (conditional evaluation, clashes, C without `auto`).
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// extract/variable: `{file, offset, length, newName, configs?, driver?,
/// overlays?}` → the plan in planRename's shape: a declaration
/// `auto newName = <expr>;` (references for lvalues, the spelled type in C
/// and before C++11) inserted before the statement, the selection replaced
/// by the name, and the other occurrences of the expression in the block as
/// `occurrence` edits, selected when they provably have the same value.
/// Fails with a message when the selection is not an expression that can be
/// extracted (not a whole expression, evaluated conditionally or on every
/// loop iteration, after a label, unevaluated, an xvalue, a bit-field, void).
/// Notes: `clash` (blocker: the name would refer to something else, or
/// something else to it), `compile` (blocker) with `newError` warnings,
/// `order` (other side effects in the statement), `template` (dependent
/// type), `occurrences` (some occurrences are not selected).
llvm::Expected<llvm::json::Value> planExtractVariable(Engine &engine, const llvm::json::Object &params,
                                                      const std::atomic<bool> &cancelled);

} // namespace opcode
