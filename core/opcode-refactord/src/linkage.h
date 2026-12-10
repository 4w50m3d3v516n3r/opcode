// Linkage and opaque handles (R2, ADR-025).
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// linkage/describe: `{file, configs?, overlays?}`. The functions and
/// variables the source file defines with external linkage that could be
/// file-local: not main, not inline, not a template or a class member, not
/// declared in another file (a header): `{symbols: [{name, kind, line}]}`.
llvm::Expected<llvm::json::Value> describeLinkage(Engine &engine, const llvm::json::Object &params,
                                                 const std::atomic<bool> &cancelled);

/// linkage/plan: describe's params plus `names` (default: all) and
/// `files`, the candidates that may use them. Each name no other candidate
/// declares or uses gets `static` on every declaration in the file; one
/// that another file uses stays, with a `usedElsewhere` warning naming the
/// place. Result as planRename's.
llvm::Expected<llvm::json::Value> planLinkage(Engine &engine, const llvm::json::Object &params,
                                             const std::atomic<bool> &cancelled);

/// struct/opaque: `{file, offset, source?, create?, files?, configs?,
/// overlays?}`. The struct defined in the header `file` at the cursor moves
/// to `source` (default: the source file of the same name beside it),
/// after its includes; the header keeps `struct S;` or `typedef struct S
/// S;`. With `create`, `S *s_create(void)` and `void s_destroy(S *)` are
/// declared in the header and defined in the source. Every candidate is
/// parsed again: a use of a member or of the struct's size elsewhere is a
/// `compile` blocker naming it.
llvm::Expected<llvm::json::Value> planOpaque(Engine &engine, const llvm::json::Object &params,
                                            const std::atomic<bool> &cancelled);

} // namespace opcode
