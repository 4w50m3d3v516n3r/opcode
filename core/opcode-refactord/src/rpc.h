// JSON-RPC 2.0 over stdio with language-server framing (Content-Length
// headers), the protocol of ADR-015 §4.
#pragma once

#include <llvm/Support/JSON.h>

#include <cstdio>
#include <mutex>
#include <optional>
#include <string>

namespace opcode {

class Channel {
public:
  Channel(std::FILE *in, std::FILE *out) : in_(in), out_(out) {}

  /// The next message, or nothing at the end of the input or on a framing
  /// error (the caller exits).
  std::optional<llvm::json::Value> read();

  void reply(const llvm::json::Value &id, llvm::json::Value result);
  void error(const llvm::json::Value &id, int code, const std::string &message);
  void notify(const std::string &method, llvm::json::Value params);

private:
  void write(const llvm::json::Value &msg);

  std::FILE *in_;
  std::FILE *out_;
  std::mutex write_;
};

// JSON-RPC error codes.
constexpr int kParseError = -32700;
constexpr int kInvalidRequest = -32600;
constexpr int kMethodNotFound = -32601;
constexpr int kInvalidParams = -32602;
constexpr int kInternalError = -32603;
constexpr int kRequestCancelled = -32800;

} // namespace opcode
