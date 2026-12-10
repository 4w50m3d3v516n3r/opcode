// The end of a plan shared by the R2 refactorings (ADR-024, ADR-025).
#include "recheck.h"

#include <llvm/Support/Path.h>

#include <algorithm>
#include <set>

namespace opcode {

namespace json = llvm::json;
using namespace ast;
using mv::Change;

llvm::Expected<json::Value> finishPlan(mv::Plan &p, const std::vector<Task> &tasks, const std::vector<std::string> &files,
                                       const std::vector<Overlay> &overlays, const std::vector<std::vector<Error>> &before,
                                       json::Array notes, json::Object symbol, const std::string &home,
                                       const std::atomic<bool> &cancelled) {
  auto fail = [](const std::string &m) { return llvm::createStringError(m); };
  const size_t nf = files.size();
  // The edits, and every candidate parsed again in every configuration.
  json::Array edits;
  std::vector<Overlay> after = overlays;
  for (auto &[key, cs] : p.changes) {
    std::stable_sort(cs.begin(), cs.end(), [](const Change &a, const Change &b) { return a.offset < b.offset; });
    for (size_t i = 1; i < cs.size(); ++i)
      if (cs[i].offset < cs[i - 1].offset + cs[i - 1].length)
        return fail("internal: overlapping edits in " + p.paths[key]);
    for (const Change &ch : cs)
      edits.push_back(json::Object{{"path", p.paths[key]},
                                   {"offset", static_cast<int64_t>(ch.offset)},
                                   {"length", static_cast<int64_t>(ch.length)},
                                   {"newText", ch.text},
                                   {"kind", "code"},
                                   {"selected", true}});
    // Insertions at one place keep their order: apply from the end.
    std::string out = p.texts[key];
    for (auto it = cs.rbegin(); it != cs.rend(); ++it)
      out.replace(it->offset, it->length, it->text);
    auto o = std::find_if(after.begin(), after.end(), [&](const Overlay &x) { return fileKey(x.path) == key; });
    if (o != after.end())
      o->text = out;
    else
      after.push_back({p.paths[key], out});
  }
  std::vector<std::vector<Error>> now(before.size());
  parallel(
      before.size(),
      [&](size_t i) {
        now[i] = run(tasks[i / nf], files[i % nf], after, [] { return std::make_unique<mv::Parse>(); });
      },
      cancelled);
  if (cancelled)
    return fail("cancelled");
  json::Array parses;
  std::set<std::string> reported;
  for (size_t i = 0; i < before.size(); ++i) {
    parses.push_back(json::Object{{"config", tasks[i / nf].config},
                                  {"file", files[i % nf]},
                                  {"ok", true},
                                  {"errors", static_cast<int64_t>(before[i].size())}});
    std::multiset<std::pair<std::string, std::string>> old;
    for (const auto &[ef, line, msg] : before[i])
      old.insert({ef, msg});
    for (const auto &[ef, line, msg] : now[i]) {
      auto it = old.find({ef, msg});
      if (it != old.end()) {
        old.erase(it);
        continue;
      }
      std::string at = llvm::sys::path::filename(ef).str() + ":" + std::to_string(line) + ": " + msg;
      if (reported.insert(at).second)
        notes.push_back(note("newError", "warning", "After the change: " + at, ef));
    }
  }
  if (!reported.empty())
    notes.push_back(
        note("compile", "blocker", "The changed code does not compile (" + *reported.begin() + ").", home));
  symbol["declarations"] = json::Array{home};
  return json::Object{
      {"symbol", std::move(symbol)},
      {"edits", std::move(edits)},
      {"notes", std::move(notes)},
      {"parses", std::move(parses)},
      {"creates", json::Array{}},
  };
}

} // namespace opcode
