// Move (R1, ADR-022): what move.cpp and move_file.cpp share.
#pragma once

#include "ast.h"

#include <clang/AST/ASTConsumer.h>
#include <clang/AST/RecursiveASTVisitor.h>
#include <llvm/ADT/STLFunctionalExtras.h>
#include <llvm/Support/JSON.h>

#include <atomic>
#include <map>
#include <optional>
#include <set>
#include <string>
#include <vector>

namespace opcode::mv {

using ast::Task;

/// A location's file key and offset (its file location; macros: none).
std::optional<std::pair<std::string, unsigned>> placeOf(const clang::SourceManager &sm, clang::SourceLocation loc);
/// "ns::Outer::" for a declaration context (namespaces and classes); none
/// for a local class or an unnamed namespace.
std::optional<std::string> qualifierOf(const clang::DeclContext *dc);
/// The include line for `header` in a file `fromFile`: relative, with '/'.
std::string includeLine(const std::string &header, const std::string &fromFile);
/// Where a new #include goes: after the last #include at the top of `text`.
unsigned includeInsertion(const std::string &text);
/// Whole lines of a declaration [b, e): its ';', its line break, comment
/// lines directly above, and one of two blank lines left behind.
std::pair<unsigned, unsigned> wholeLines(const std::string &t, unsigned b, unsigned e);
/// Where a source includes its own header: before its first #include.
unsigned ownIncludeAt(const std::string &text);
bool isHeader(const std::string &path);
/// Whether `path` exists, in the overlays or on disk.
bool existing(const std::vector<Overlay> &overlays, const std::string &path);

struct Change {
  unsigned offset, length;
  std::string text;
};

/// The declarations a part of the AST names.
struct Names : clang::RecursiveASTVisitor<Names> {
  bool VisitDeclRefExpr(clang::DeclRefExpr *r) {
    add(r->getDecl());
    return true;
  }
  bool VisitMemberExpr(clang::MemberExpr *m) {
    add(m->getMemberDecl());
    return true;
  }
  bool VisitTypeLoc(clang::TypeLoc tl) {
    if (const clang::Type *t = tl.getTypePtr())
      if (const auto *tag = t->getAsTagDecl())
        add(tag);
    if (auto td = tl.getAs<clang::TypedefTypeLoc>())
      add(td.getDecl());
    return true;
  }
  bool VisitCXXConstructExpr(clang::CXXConstructExpr *c) {
    add(c->getConstructor());
    return true;
  }
  void add(const clang::Decl *d) {
    if (d)
      decls.insert(d);
  }
  std::set<const clang::Decl *> decls;
};

/// The files a unit includes (keys).
class Includes : public clang::ASTConsumer {
public:
  explicit Includes(std::set<std::string> &files) : files_(files) {}
  void HandleTranslationUnit(clang::ASTContext &ctx) override {
    const clang::SourceManager &sm = ctx.getSourceManager();
    for (auto it = sm.fileinfo_begin(); it != sm.fileinfo_end(); ++it) {
      llvm::SmallString<256> path(it->first.getName());
      sm.getFileManager().makeAbsolutePath(path);
      files_.insert(fileKey(path));
    }
  }

private:
  std::set<std::string> &files_;
};

/// An idle consumer: parse for errors only.
class Parse : public clang::ASTConsumer {};

/// The edits of a move, file by file.
struct Plan {
  std::map<std::string, std::vector<Change>> changes; // file key → changes
  std::map<std::string, std::string> paths, texts;    // file key → path, text before
  std::set<std::string> created;
  llvm::json::Array notes;

  void file(const std::string &path, const std::string &text) {
    paths[fileKey(path)] = path;
    texts[fileKey(path)] = text;
  }
  void add(const std::string &path, Change c) { changes[fileKey(path)].push_back(std::move(c)); }
};

std::string applyChanges(const std::string &text, std::vector<Change> cs);

/// The main file's #include lines through which `decls` are reached (quoted
/// ones respelled for `target`'s folder), and the files they name. Names of
/// declarations in the main file itself go to `local`; `skip` leaves some out.
void reachingIncludes(const clang::SourceManager &sm, const std::set<const clang::Decl *> &decls,
                      const std::string &text, const std::string &target, std::set<std::string> &includes,
                      std::set<std::string> &needed, std::vector<std::string> *local,
                      llvm::function_ref<bool(const clang::Decl *)> skip);

/// The plan's result: the edits, and every file in `checkFiles` and the
/// candidates parsed again in every configuration (new errors: a compile
/// blocker).
llvm::Expected<llvm::json::Value> finish(Plan &p, const std::vector<Task> &tasks, const std::vector<Overlay> &overlays,
                                         const llvm::json::Object &params, std::vector<std::string> checkFiles,
                                         const std::string &symbol, const std::string &kind,
                                         const std::atomic<bool> &cancelled);

} // namespace opcode::mv
