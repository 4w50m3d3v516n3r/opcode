// Inline (R1): replace uses of a symbol with its definition.
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>
#include <string>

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

/// inline/plan on a function (`target` is its USR; `files` are the
/// candidate files): every call (or, with `all: false`, the call at the
/// cursor) becomes the body. A body that is one return statement replaces a
/// call expression, parenthesized where needed; a void function's statements
/// replace a call statement, in braces when they or the parameters declare
/// variables. An argument replaces its parameter when that keeps its value,
/// type and evaluation count; in statements other parameters become locals.
/// With every call inlined and no other use, the function's declarations and
/// definition go (else a `kept` warning). Fails with the reason for members,
/// templates, variadic, recursive and other functions it does not handle.
/// Notes: `clash` (a name would refer to something else), `compile`.
llvm::Expected<llvm::json::Value> planInlineFunction(Engine &engine, const llvm::json::Object &params,
                                                     const std::string &target,
                                                     const std::atomic<bool> &cancelled);

} // namespace opcode
