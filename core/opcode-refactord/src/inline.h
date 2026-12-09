// Inline (R1): replace uses of a symbol with its definition.
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// inline/plan: `{file, offset, all?, configs?, driver?, overlays?}`, the
/// cursor on a local variable's declaration or a use of it → the plan in
/// planRename's shape. Every use (or, with `all: false`, the use at the
/// cursor) is replaced by the initializer, parenthesized only where the
/// operator precedence at the use needs it, and the declaration is deleted.
/// Fails with the reason when the variable is changed after its declaration
/// (a reference's referent may be), declared with others or in a condition,
/// initialized with another type or not with `=`, used in a macro, or when
/// its initializer has side effects or reads something that changes and the
/// use is not the next statement. Notes: `clash` (a name of the initializer
/// would refer to something else at a use), `compile` with `newError`.
llvm::Expected<llvm::json::Value> planInline(Engine &engine, const llvm::json::Object &params,
                                             const std::atomic<bool> &cancelled);

} // namespace opcode
