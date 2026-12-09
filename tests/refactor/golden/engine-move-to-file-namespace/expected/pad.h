#pragma once

#include <string>

namespace text {
inline std::string pad(const std::string &s, size_t n) {
  std::string out = s;
  out.resize(n, '.');
  return out;
}
} // namespace text
