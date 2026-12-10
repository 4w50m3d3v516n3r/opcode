// opcode-refactord: JSON-RPC over stdio (ADR-015 §4). A reader thread takes
// messages (and cancellations) while a worker answers requests in order, so a
// long parse can be cancelled and the core never waits on a full pipe.
#include "engine.h"
#include "classes.h"
#include "constants.h"
#include "linkage.h"
#include "extract.h"
#include "fields.h"
#include "inline.h"
#include "includes.h"
#include "move.h"
#include "rename.h"
#include "rpc.h"
#include "signature.h"

#include <llvm/Support/FileSystem.h>
#include <llvm/Support/Path.h>

#include <chrono>
#include <cstdlib>
#include <condition_variable>
#include <deque>
#include <thread>

#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace opcode {
void setResourceDir(std::string dir);
}

namespace {

namespace json = llvm::json;
using opcode::Channel;

struct Request {
  json::Value id = nullptr;
  std::string method;
  json::Object params;
};

std::string idKey(const json::Value &id) {
  std::string s;
  llvm::raw_string_ostream os(s);
  os << id;
  return os.str();
}

class Server {
public:
  explicit Server(Channel &ch) : ch_(ch) {}

  int run() {
    std::thread worker([this] { work(); });
    while (auto msg = ch_.read()) {
      const json::Object *o = msg->getAsObject();
      if (!o || o->get("__invalid")) {
        ch_.error(nullptr, opcode::kParseError, "invalid message");
        continue;
      }
      std::string method = o->getString("method").value_or("").str();
      const json::Value *id = o->get("id");
      if (!id) {
        if (method == "exit")
          break;
        if (method == "$/cancelRequest")
          if (const json::Object *p = o->getObject("params"))
            if (const json::Value *cid = p->get("id"))
              cancel(idKey(*cid));
        continue;
      }
      json::Object params;
      if (const json::Object *p = o->getObject("params"))
        params = *p;
      std::lock_guard<std::mutex> lock(mutex_);
      queue_.push_back({*id, method, std::move(params)});
      ready_.notify_one();
    }
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stopping_ = true;
      current_cancelled_ = true;
      ready_.notify_one();
    }
    worker.join();
    return shutdown_ ? 0 : 1;
  }

private:
  void cancel(const std::string &key) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (key == current_)
      current_cancelled_ = true;
    for (auto &r : queue_)
      if (idKey(r.id) == key)
        r.method = "$cancelled";
  }

  void work() {
    for (;;) {
      Request r;
      {
        std::unique_lock<std::mutex> lock(mutex_);
        ready_.wait(lock, [this] { return stopping_ || !queue_.empty(); });
        if (stopping_)
          return;
        r = std::move(queue_.front());
        queue_.pop_front();
        current_ = idKey(r.id);
        current_cancelled_ = false;
      }
      handle(r);
      std::lock_guard<std::mutex> lock(mutex_);
      current_.clear();
    }
  }

  void handle(Request &r) {
    if (r.method == "$cancelled")
      return ch_.error(r.id, opcode::kRequestCancelled, "cancelled");
    if (r.method == "initialize")
      return ch_.reply(r.id, json::Object{
                                 {"name", "opcode-refactord"},
                                 {"llvmVersion", OPCODE_LLVM_VERSION},
                                 {"capabilities", json::Object{{"check", true}, {"rename", true}, {"includes", true}, {"delete", true}, {"extractVariable", true}, {"extractFunction", true}, {"inline", true}, {"moveDefinition", true}, {"createMatching", true}, {"moveToFile", true}, {"moveToNamespace", true}, {"changeSignature", true}, {"encapsulateField", true}, {"classes", true}, {"constants", true}, {"macros", true}, {"linkage", true}, {"opaque", true}}},
                             });
    if (r.method == "shutdown") {
      shutdown_ = true;
      return ch_.reply(r.id, nullptr);
    }
    if (r.method == "compileDatabases/load")
      return ch_.reply(r.id, engine_.loadDatabases(r.params));
    if (r.method == "document/check") {
#ifdef OPCODE_REFACTORD_TESTING
      // Lets end-to-end tests kill the engine while a check runs.
      if (const char *delay = std::getenv("OPCODE_REFACTORD_CHECK_DELAY_MS"))
        std::this_thread::sleep_for(std::chrono::milliseconds(std::atoi(delay)));
#endif
      auto result = engine_.check(r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "includes/rename") {
      auto result = opcode::planIncludesRename(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "signature/describe" || r.method == "signature/plan") {
      auto result = r.method == "signature/describe"
                        ? opcode::describeSignature(engine_, r.params, current_cancelled_)
                        : opcode::planSignature(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "class/describe" || r.method == "class/plan") {
      auto result = r.method == "class/describe" ? opcode::describeClass(engine_, r.params, current_cancelled_)
                                                 : opcode::planClass(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "constant/introduce" || r.method == "macro/toConstant" || r.method == "macro/toFunction") {
      auto result = r.method == "constant/introduce" ? opcode::introduceConstant(engine_, r.params, current_cancelled_)
                    : r.method == "macro/toConstant"  ? opcode::macroToConstant(engine_, r.params, current_cancelled_)
                                                      : opcode::macroToFunction(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "linkage/describe" || r.method == "linkage/plan" || r.method == "struct/opaque") {
      auto result = r.method == "linkage/describe" ? opcode::describeLinkage(engine_, r.params, current_cancelled_)
                    : r.method == "linkage/plan"   ? opcode::planLinkage(engine_, r.params, current_cancelled_)
                                                   : opcode::planOpaque(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "field/encapsulate") {
      auto result = opcode::planEncapsulateField(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "move/namespace") {
      auto result = opcode::planMoveToNamespace(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "move/file") {
      auto result = opcode::planMoveToFile(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "files/createMatching") {
      auto result = opcode::planCreateMatching(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "move/definition") {
      auto result = opcode::planMoveDefinition(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "inline/plan") {
      auto result = opcode::planInline(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "extract/function") {
      auto result = opcode::planExtractFunction(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "extract/variable") {
      auto result = opcode::planExtractVariable(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "delete/plan") {
      auto result = opcode::planDelete(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
    if (r.method == "rename/plan") {
      auto result = opcode::planRename(engine_, r.params, current_cancelled_);
      if (!result)
        return ch_.error(r.id, current_cancelled_ ? opcode::kRequestCancelled : opcode::kInvalidParams,
                         llvm::toString(result.takeError()));
      return ch_.reply(r.id, std::move(*result));
    }
#ifdef OPCODE_REFACTORD_TESTING
    if (r.method == "debug/sleep") {
      int64_t ms = r.params.getInteger("ms").value_or(0);
      auto until = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
      while (std::chrono::steady_clock::now() < until) {
        if (current_cancelled_)
          return ch_.error(r.id, opcode::kRequestCancelled, "cancelled");
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
      return ch_.reply(r.id, json::Object{{"slept", ms}});
    }
    if (r.method == "debug/crash")
      std::_Exit(3);
#endif
    ch_.error(r.id, opcode::kMethodNotFound, "unknown method " + r.method);
  }

  Channel &ch_;
  opcode::Engine engine_;
  std::mutex mutex_;
  std::condition_variable ready_;
  std::deque<Request> queue_;
  std::string current_;
  std::atomic<bool> current_cancelled_{false};
  bool stopping_ = false;
  bool shutdown_ = false;
};

} // namespace

int main(int argc, char **argv) {
#ifdef _WIN32
  // The framing counts bytes: no CRLF translation.
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  // Builtin headers (stddef.h, intrinsics) ship next to the executable.
  std::string exe = llvm::sys::fs::getMainExecutable(argc ? argv[0] : "", reinterpret_cast<void *>(&main));
  llvm::SmallString<256> resources(llvm::sys::path::parent_path(exe));
  llvm::sys::path::append(resources, "clang-resource");
  if (llvm::sys::fs::is_directory(resources))
    opcode::setResourceDir(resources.str().str());

  Channel ch(stdin, stdout);
  return Server(ch).run();
}
