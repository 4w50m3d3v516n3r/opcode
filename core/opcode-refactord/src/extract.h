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

/// extract/function: `{file, offset, length, newName, configs?, driver?,
/// overlays?}` → a `static` function before the enclosing one with the
/// selected statements, and the call in their place. Locals the selection
/// reads are parameters by value (const T & for classes), locals it may
/// change are T & (T * in C, the uses rewritten to (*x)). One variable
/// declared in the selection and used after it is returned. A `return` in
/// the selection: at the end of the function the call is returned; in the
/// middle, a void function returns bool (`if (f(...)) return;`), another
/// std::optional (C++17). Fails with the reason for members (this),
/// __func__, break/continue/case/goto leaving the selection, static locals,
/// several variables used after it, templates and variadic arguments. Notes:
/// `clash`, `compile` and `newError` as for extract/variable, `configs`.
llvm::Expected<llvm::json::Value> planExtractFunction(Engine &engine, const llvm::json::Object &params,
                                                      const std::atomic<bool> &cancelled);

} // namespace opcode
