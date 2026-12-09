// Move (R1, ADR-022).
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// move/definition: `{file, offset, to: "source" | "header", target, files?,
/// configs?, driver?, overlays?}`. The function whose definition is around
/// the cursor in `file` moves to `target`, its matching source or header.
///
/// To the source: the definition is written there (created when missing)
/// with its name qualified, without default arguments, override, final and
/// inline, a return type declared in its class qualified; the header keeps a
/// declaration (or nothing, when it is declared elsewhere too) and is
/// included by the source. To the header: the header's declaration gets the
/// body (a free function becomes inline), with the includes the body needs;
/// the source loses the definition. Fails with the reason for templates,
/// constexpr, internal linkage, friends, function-try-blocks, macros and a
/// header without (or with several) declarations. The files and the
/// candidates are parsed again: new errors are a `compile` blocker.
/// Result as planRename's, with `creates: [path]`.
llvm::Expected<llvm::json::Value> planMoveDefinition(Engine &engine, const llvm::json::Object &params,
                                                     const std::atomic<bool> &cancelled);

} // namespace opcode
