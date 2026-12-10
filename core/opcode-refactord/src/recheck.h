// The end of a plan shared by the R2 refactorings (ADR-024, ADR-025):
// the edits as JSON, and every candidate parsed again with them.
#pragma once

#include "ast.h"
#include "move_internal.h"

#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>

namespace opcode {

/// The plan's edits, applied over `overlays`, and `files` parsed again in
/// every task (index `t * files.size() + f`, as `before`): each error the
/// change adds is a `newError` warning, and any a `compile` blocker. The
/// result as planRename's, with `symbol` and `notes`.
llvm::Expected<llvm::json::Value> finishPlan(mv::Plan &p, const std::vector<ast::Task> &tasks,
                                             const std::vector<std::string> &files,
                                             const std::vector<Overlay> &overlays,
                                             const std::vector<std::vector<ast::Error>> &before, llvm::json::Array notes,
                                             llvm::json::Object symbol, const std::string &home,
                                             const std::atomic<bool> &cancelled);

} // namespace opcode
