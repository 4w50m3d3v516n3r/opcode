#pragma once

namespace geo {

struct Rect {
  int w = 0, h = 0;
};

/// The area of r.
int area(const Rect &r);

} // namespace geo
