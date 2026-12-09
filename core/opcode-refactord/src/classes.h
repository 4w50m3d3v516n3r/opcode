// Class refactorings (R2, ADR-024): extract interface, superclass and
// class, pull members up and push them down.
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// class/describe: `{file, offset, files?, configs?, driver?, overlays?}`.
/// The class at the cursor (its name, or a member of it) as `{name,
/// qualifiedName, at, members: [{name, kind, access, signature, virtual,
/// static}], bases: [{name, inProject}]}`: `at` is the
/// index of the member at the cursor (-1 for none); `kind` is field,
/// method, static, constructor, destructor, type or other.
llvm::Expected<llvm::json::Value> describeClass(Engine &engine, const llvm::json::Object &params,
                                               const std::atomic<bool> &cancelled);

/// class/plan: describe's params plus `mode` and the members (indices into
/// describe's list):
/// - `extractInterface` (`members`, `name`): their pure virtual declarations
///   in a new class before the class, which derives from it; they get
///   `override`.
/// - `extractSuperclass` (`members`, `name`): they move to a new base class
///   (private ones become protected); out-of-line definitions follow.
/// - `pullUp` (`members`, `base`): they move to that direct base.
/// - `pushDown` (`members`): they move to every direct derived class in the
///   candidates; a virtual one leaves a pure declaration behind.
/// - `extractClass` (`members`, `name`, `field`): data members (and member
///   functions using only them) move to a new class held as `field`.
/// A moved function that uses a member that stays is a `staysBehind`
/// blocker; a constructor that initializes a moved field `ctorInit`; a use
/// through the base of a member pushed down `usedThroughBase`. Every
/// candidate is parsed again in every configuration. Result as planRename's.
llvm::Expected<llvm::json::Value> planClass(Engine &engine, const llvm::json::Object &params,
                                           const std::atomic<bool> &cancelled);

} // namespace opcode
