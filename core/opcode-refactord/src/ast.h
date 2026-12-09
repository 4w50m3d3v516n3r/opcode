// Helpers the engine's AST-based refactorings share (extract, inline):
// ranges in the main file, visitors, running a consumer per configuration,
// and how an expression is evaluated and used.
#pragma once

#include "engine.h"

#include <clang/AST/ASTConsumer.h>
#include <clang/AST/ASTContext.h>
#include <clang/AST/RecursiveASTVisitor.h>
#include <clang/Basic/SourceManager.h>
#include <clang/Frontend/CompilerInstance.h>
#include <clang/Frontend/FrontendAction.h>
#include <clang/Lex/Lexer.h>
#include <llvm/Support/Error.h>
#include <llvm/Support/JSON.h>

#include <atomic>
#include <functional>
#include <memory>
#include <optional>
#include <type_traits>
#include <string>
#include <tuple>
#include <vector>

namespace opcode::ast {

namespace json = llvm::json;

using Error = std::tuple<std::string, unsigned, std::string>; // file key, line, message

/// What one configuration says about a refactored text (after a re-parse).
struct Check {
  bool parsed = false;
  std::vector<std::string> clashes;
  std::vector<Error> errors;
};

/// A file's text: its overlay, else the disk.
std::string fileText(const std::vector<Overlay> &overlays, const std::string &path);
bool isIdent(const std::string &s);
/// `s` without white space.
std::string squeeze(llvm::StringRef s);
/// The white space a line starts with, and where the line starts.
std::string indentOf(const std::string &text, unsigned offset);
unsigned lineStartOf(const std::string &text, unsigned offset);

/// The main file's [begin, end) of a node, or nothing (in a macro body,
/// another file).
template <typename Node>
std::optional<std::pair<unsigned, unsigned>> rangeOf(const Node *n, const clang::SourceManager &sm,
                                                     const clang::LangOptions &lo) {
  clang::CharSourceRange r = clang::Lexer::makeFileCharRange(
      clang::CharSourceRange::getTokenRange(n->getSourceRange()), sm, lo);
  if (r.isInvalid())
    return std::nullopt;
  auto b = sm.getDecomposedLoc(r.getBegin());
  auto e = sm.getDecomposedLoc(r.getEnd());
  if (b.first != sm.getMainFileID() || e.first != b.first || e.second < b.second)
    return std::nullopt;
  return std::make_pair(b.second, e.second);
}

/// The expression as it is used: without wrappers that do not change its
/// value (cleanups, temporaries, an elidable copy of an lvalue).
const clang::Expr *used(const clang::Expr *e);

/// Whether a type names something declared inside a function.
bool localType(clang::QualType t);

/// Main-file declarations only (headers are not searched).
template <typename Derived> class MainFileVisitor : public clang::RecursiveASTVisitor<Derived> {
public:
  explicit MainFileVisitor(clang::ASTContext &ctx) : ctx_(ctx), sm_(ctx.getSourceManager()) {}
  bool TraverseDecl(clang::Decl *d) {
    if (d && !llvm::isa<clang::TranslationUnitDecl>(d) && d->getBeginLoc().isValid() &&
        !sm_.isInMainFile(sm_.getExpansionLoc(d->getBeginLoc())))
      return true;
    return clang::RecursiveASTVisitor<Derived>::TraverseDecl(d);
  }

protected:
  clang::ASTContext &ctx_;
  const clang::SourceManager &sm_;
};

/// Every expression in a statement, and the local variables read only.
class Collector : public clang::RecursiveASTVisitor<Collector> {
public:
  bool VisitExpr(clang::Expr *e) {
    exprs.push_back(e);
    return true;
  }
  bool shouldVisitLambdaBody() const { return true; }
  std::vector<const clang::Expr *> exprs;
};

/// Every statement under a node (lambda bodies included).
class Statements : public clang::RecursiveASTVisitor<Statements> {
public:
  bool VisitStmt(clang::Stmt *s) {
    all.push_back(s);
    return true;
  }
  bool shouldVisitLambdaBody() const { return true; }
  std::vector<const clang::Stmt *> all;
};

/// Why an expression under `parent` (reached through `child`; null for a
/// variable's initializer) does not run exactly once per run of its
/// statement ("" when it does).
std::string context(const clang::Stmt *parent, const clang::Stmt *child);

/// Whether `x` is sequenced before the expression whose ancestors (from it
/// up to its statement) are `chain`.
bool sequencedBefore(clang::ASTContext &ctx, const clang::Expr *x, const std::vector<const void *> &chain);

/// Whether `x` is evaluated where it is written (not in an unevaluated
/// operand or a lambda) inside `block`.
bool evaluatedIn(clang::ASTContext &ctx, const clang::Expr *x, const clang::CompoundStmt *block);

/// Whether every name in `e` is a constant or a local that the function
/// around `block` only ever reads.
bool stable(clang::ASTContext &ctx, const clang::Expr *e, const clang::CompoundStmt *block);

/// Whether the variable `e` names may be changed (or escape) where it is
/// used: assigned, incremented, its address taken, bound to a non-const
/// reference, a non-const member called. Unknown uses count as writes.
bool mayWrite(clang::ASTContext &ctx, const clang::Expr *e);

template <typename Make> class Factory : public clang::tooling::FrontendActionFactory {
public:
  explicit Factory(Make make) : make_(std::move(make)) {}
  std::unique_ptr<clang::FrontendAction> create() override {
    struct Action : clang::ASTFrontendAction {
      Make make;
      explicit Action(Make m) : make(std::move(m)) {}
      // A maker that takes the CompilerInstance can add preprocessor
      // callbacks before the file is read.
      std::unique_ptr<clang::ASTConsumer> CreateASTConsumer(clang::CompilerInstance &ci, llvm::StringRef) override {
        if constexpr (std::is_invocable_v<Make &, clang::CompilerInstance &>)
          return make(ci);
        else
          return make();
      }
    };
    return std::make_unique<Action>(make_);
  }

private:
  Make make_;
};

struct Task {
  std::string config;
  clang::tooling::CompilationDatabase *db;
};

/// Runs `make()`'s consumer over `file` in `task`; returns the errors.
template <typename Make>
std::vector<Error> run(const Task &task, const std::string &file, const std::vector<Overlay> &overlays, Make make) {
  clang::tooling::ClangTool tool(*task.db, {file}, std::make_shared<clang::PCHContainerOperations>(),
                                 overlayFileSystem(overlays));
  configureTool(tool);
  DiagnosticCollector diags;
  tool.setDiagnosticConsumer(&diags);
  Factory<Make> factory(std::move(make));
  tool.run(&factory);
  std::vector<Error> errors;
  for (const json::Value &v : diags.diagnostics) {
    const json::Object *d = v.getAsObject();
    if (d && d->getString("severity") == "error")
      errors.emplace_back(fileKey(d->getString("path").value_or("")),
                          static_cast<unsigned>(d->getInteger("line").value_or(0)),
                          d->getString("message").value_or("").str());
  }
  return errors;
}

/// One task per configuration (`configs`, else every loaded one, else the
/// fallback database with `driver`).
llvm::Expected<std::vector<Task>> tasksFor(Engine &engine, const llvm::json::Object &params,
                                           std::unique_ptr<clang::tooling::CompilationDatabase> &fallback);

llvm::json::Object note(const std::string &code, const std::string &severity, const std::string &message,
                        const std::string &path = {});

/// A place in a file: its key and the [begin, end) of a node there.
struct Span {
  std::string file;
  unsigned begin = 0, end = 0;
};

/// Where a node is written (not in a macro), in any file of the unit.
template <typename Node> std::optional<Span> spanOf(const Node *n, const clang::ASTContext &ctx) {
  const clang::SourceManager &sm = ctx.getSourceManager();
  clang::SourceRange r = n->getSourceRange();
  if (r.isInvalid() || r.getBegin().isMacroID() || r.getEnd().isMacroID())
    return std::nullopt;
  clang::SourceLocation end = clang::Lexer::getLocForEndOfToken(r.getEnd(), 0, sm, ctx.getLangOpts());
  auto b = sm.getDecomposedLoc(r.getBegin());
  auto e = sm.getDecomposedLoc(end);
  if (b.first != e.first || e.second < b.second)
    return std::nullopt;
  auto entry = sm.getFileEntryRefForID(b.first);
  if (!entry)
    return std::nullopt;
  llvm::SmallString<256> path(entry->getName());
  sm.getFileManager().makeAbsolutePath(path);
  return Span{fileKey(path), b.second, e.second};
}

/// How tightly an expression as written binds (higher is tighter; 16 is a
/// primary or postfix expression, 17 a parenthesized one).
int precedence(const clang::Expr *e);

/// Whether an expression of precedence `p` needs parentheses in place of
/// the expression `use`.
bool needParens(clang::ASTContext &ctx, const clang::Expr *use, int p);

/// The 1-based line of `offset` in `text`.
unsigned lineOf(const std::string &text, unsigned offset);

/// A declaration's USR, "" when it has none.
std::string declUsr(const clang::Decl *d);

/// Runs `fn(0)` … `fn(n - 1)` on CPU cores / 2 threads (spec §6: the
/// sidecar's memory stays bounded); jobs not started yet are skipped once
/// `cancelled` is set.
void parallel(size_t n, const std::function<void(size_t)> &fn, const std::atomic<bool> &cancelled);

} // namespace opcode::ast
