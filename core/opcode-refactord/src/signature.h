// Change signature (R2, ADR-023).
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// signature/describe: `{file, offset, files?, configs?, driver?,
/// overlays?}`. The function at the cursor (its name in a declaration, a
/// definition or a call) as `{name, qualifiedName, language: "c" | "c++",
/// returnType, parameters: [{name, type, default}], variadic, member,
/// const, noexcept, nodiscard, virtual, functions: [{name, path, line}],
/// calls}`: `functions` are the declarations it is one with (itself and,
/// for a virtual function, every override in the hierarchy), `calls` the
/// calls found in `files`. Fails with the reason for what cannot change
/// (operators, constructors, templates, system headers, main).
llvm::Expected<llvm::json::Value> describeSignature(Engine &engine, const llvm::json::Object &params,
                                                   const std::atomic<bool> &cancelled);

/// signature/plan: describe's params plus the new signature:
/// `parameters: [{from?, name, type, default?, value?: {kind: "default" |
/// "literal" | "todo", text?}}]` (`from`: the old parameter's index; absent
/// for a new one, which needs `value`), and optionally `returnType`,
/// `const`, `noexcept`, `nodiscard`. Every declaration and definition of
/// every function in the hierarchy and every call in `files` changes; calls
/// in macro bodies and the function's address taken are blockers when they
/// would need a change, dependent calls in templates and uses in code no
/// configuration compiles are warnings. The changed files and the
/// candidates are parsed again in every configuration: new errors are a
/// `compile` blocker, a name in a changed body that would refer to another
/// declaration a `clash` blocker. Result as planRename's.
llvm::Expected<llvm::json::Value> planSignature(Engine &engine, const llvm::json::Object &params,
                                                const std::atomic<bool> &cancelled);

} // namespace opcode
