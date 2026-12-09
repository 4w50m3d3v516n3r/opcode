#include "rpc.h"

#include <llvm/Support/raw_ostream.h>

#include <cstring>
#include <vector>

namespace opcode {

namespace {
constexpr size_t kMaxMessage = 256u * 1024u * 1024u;

bool readLine(std::FILE *in, std::string &line) {
  line.clear();
  for (int c; (c = std::fgetc(in)) != EOF;) {
    if (c == '\n') {
      if (!line.empty() && line.back() == '\r')
        line.pop_back();
      return true;
    }
    line.push_back(static_cast<char>(c));
    if (line.size() > 4096)
      return false;
  }
  return false;
}
} // namespace

std::optional<llvm::json::Value> Channel::read() {
  size_t length = 0;
  bool haveLength = false;
  std::string line;
  for (;;) {
    if (!readLine(in_, line))
      return std::nullopt;
    if (line.empty())
      break;
    static const char kHeader[] = "Content-Length:";
    if (line.compare(0, sizeof kHeader - 1, kHeader) == 0) {
      length = std::strtoull(line.c_str() + sizeof kHeader - 1, nullptr, 10);
      haveLength = true;
    }
  }
  if (!haveLength || length > kMaxMessage)
    return std::nullopt;
  std::vector<char> body(length);
  if (length && std::fread(body.data(), 1, length, in_) != length)
    return std::nullopt;
  auto parsed = llvm::json::parse(llvm::StringRef(body.data(), body.size()));
  if (!parsed) {
    llvm::consumeError(parsed.takeError());
    // A malformed message is answered, not fatal.
    return llvm::json::Value(llvm::json::Object{{"__invalid", true}});
  }
  return std::move(*parsed);
}

void Channel::write(const llvm::json::Value &msg) {
  std::string body;
  llvm::raw_string_ostream os(body);
  os << msg;
  os.flush();
  std::lock_guard<std::mutex> lock(write_);
  std::fprintf(out_, "Content-Length: %zu\r\n\r\n", body.size());
  std::fwrite(body.data(), 1, body.size(), out_);
  std::fflush(out_);
}

void Channel::reply(const llvm::json::Value &id, llvm::json::Value result) {
  write(llvm::json::Object{{"jsonrpc", "2.0"}, {"id", id}, {"result", std::move(result)}});
}

void Channel::error(const llvm::json::Value &id, int code, const std::string &message) {
  write(llvm::json::Object{
      {"jsonrpc", "2.0"}, {"id", id}, {"error", llvm::json::Object{{"code", code}, {"message", message}}}});
}

void Channel::notify(const std::string &method, llvm::json::Value params) {
  write(llvm::json::Object{{"jsonrpc", "2.0"}, {"method", method}, {"params", std::move(params)}});
}

} // namespace opcode
