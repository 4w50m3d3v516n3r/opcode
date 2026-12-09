#pragma once

namespace geo {
struct Box {
  using size_type = unsigned;
  size_type count() const;
  size_type n = 3;
};
} // namespace geo
