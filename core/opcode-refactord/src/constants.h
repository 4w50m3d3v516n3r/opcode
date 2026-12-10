// Named constants and macros (R2, ADR-025).
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// constant/introduce: `{file, offset, name, form, scope, files?, configs?,
/// overlays?}`. The literal at the cursor (integer, floating, character or
/// string) becomes the constant `name`, declared before the top-level
/// declaration around the first replaced literal. `form`: constexpr,
/// static const, define or enum (C, integers), by language (constexpr in C
/// only for C23). `scope`: this (the literal at the cursor), function or
/// file (every equal literal there: same type and value). A declaration or
/// macro named `name` anywhere in the unit is a `clash` blocker. Result as
/// planRename's.
llvm::Expected<llvm::json::Value> introduceConstant(Engine &engine, const llvm::json::Object &params,
                                                   const std::atomic<bool> &cancelled);

/// macro/toConstant: `{file, offset, form, files?, configs?, overlays?}`.
/// The object-like macro named at the cursor (its #define or a use)
/// becomes a constant of `form` (constexpr, static const, enum in C)
/// where it is defined; its uses stay. Every expansion in the candidates
/// must be a whole expression of one type: a use in #if, #ifdef,
/// defined() or #undef is a `preprocessor` blocker, any other a
/// `notExpression` blocker, two types a `types` blocker.
llvm::Expected<llvm::json::Value> macroToConstant(Engine &engine, const llvm::json::Object &params,
                                                 const std::atomic<bool> &cancelled);

/// macro/toFunction: `{file, offset, files?, configs?, overlays?}`. The
/// function-like macro named at the cursor becomes `static inline` (C++:
/// `inline`) function where it is defined; calls stay. Parameter types come
/// from the arguments at every expansion, the return type from the
/// expansion; `#`, `##`, variadic macros and unused parameters are refused.
/// Blockers: `preprocessor`, `notExpression`, `types` (two types for one
/// parameter), `lvalue` (the macro writes an argument, or its result is
/// written), `name` (the body names something declared after the macro or
/// local to where it is used). A parameter used twice with an argument that
/// has side effects is a `sideEffects` warning.
llvm::Expected<llvm::json::Value> macroToFunction(Engine &engine, const llvm::json::Object &params,
                                                 const std::atomic<bool> &cancelled);

} // namespace opcode
