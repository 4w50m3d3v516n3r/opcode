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

/// files/createMatching: `{file, target, files?, configs?, driver?,
/// overlays?}`. Creates `target`, the matching source or header of `file`.
///
/// For a header: a source that includes it and gets the definitions of its
/// non-template inline functions (as move/definition to the source; those
/// that cannot move stay, named in a `notMoved` warning). For a source: a
/// header with `#pragma once`, the includes its declarations need and a
/// declaration of every function the source defines with external linkage
/// that no other header declares (in its namespaces; default arguments move
/// into the declaration); the source includes it first. Checked like
/// move/definition. Fails when `target` exists.
llvm::Expected<llvm::json::Value> planCreateMatching(Engine &engine, const llvm::json::Object &params,
                                                     const std::atomic<bool> &cancelled);

/// move/file: `{file, offset, target, originSource?, targetSource?, files?,
/// configs?, driver?, overlays?}`. The free function or class declared at
/// the cursor in the header `file` moves to the header `target` (created
/// when missing), in its namespaces, with the members defined outside the
/// class and the includes they need; its definitions in `originSource` move
/// to `targetSource` (created when missing). The origin includes the target
/// when it still uses the symbol, or declares a class forward when it only
/// names it through pointers and references; every candidate that uses it
/// includes the target. Refused with the reason when the moved code uses
/// something that stays behind, for main, macros, extern "C" blocks and
/// unnamed namespaces. Checked like move/definition.
llvm::Expected<llvm::json::Value> planMoveToFile(Engine &engine, const llvm::json::Object &params,
                                                 const std::atomic<bool> &cancelled);

/// move/namespace: `{file, offset, namespace, files?, configs?, driver?,
/// overlays?}`. The free function or class declared at the cursor moves to
/// `namespace` ("a::b", from the global namespace): in every candidate,
/// each declaration of it is wrapped in the namespace (leaving the old
/// namespaces down to the part they share, entering the new ones, and
/// back); a definition with a qualified name gets the new qualifier; every
/// use outside the namespace is qualified with it; inside what moves, names
/// of the old namespace that the new one does not see are qualified. Fails
/// with the reason for main, C linkage, unnamed namespaces, uses in macros
/// and calls through dependent names. Checked like move/definition.
llvm::Expected<llvm::json::Value> planMoveToNamespace(Engine &engine, const llvm::json::Object &params,
                                                      const std::atomic<bool> &cancelled);

} // namespace opcode
