#pragma once

namespace geo {
struct Box {
  using size_type = unsigned;
  size_type count() const { return n; }
  size_type n = 3;
};
} // namespace geo
