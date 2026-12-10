// Encapsulate field (R2, ADR-024).
#pragma once

#include "engine.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// field/encapsulate: `{file, offset, files?, configs?, driver?, overlays?,
/// getter, setter?, field?}`. The data member at the cursor (its
/// declaration or a use) gets a getter (`const`, by value for scalars, else
/// `const T &`) and, unless `setter` is empty, a setter; `field` renames it.
/// A public field becomes private: its declaration's line gets the accessors
/// and the field moves to a private part at the end of the class. Uses
/// outside the class's own members go through the accessors (`o.x` →
/// `o.x()`, `o.x = v` → `o.setX(v)`, `o.x += v` and `++o.x` →
/// `o.setX(o.x() + v)`); its address, a non-const reference to it, a
/// member pointer, an assignment whose value is used and aggregate
/// initialization of the class are blockers naming the place. Every
/// candidate is parsed again in every configuration. Result as planRename's.
llvm::Expected<llvm::json::Value> planEncapsulateField(Engine &engine, const llvm::json::Object &params,
                                                       const std::atomic<bool> &cancelled);

} // namespace opcode
