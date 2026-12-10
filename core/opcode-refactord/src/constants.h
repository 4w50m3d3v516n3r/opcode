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

} // namespace opcode
