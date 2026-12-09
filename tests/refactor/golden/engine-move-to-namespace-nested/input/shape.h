#pragma once

namespace geo {

struct Rect {
  int w = 0, h = 0;
};

int area(const Rect &r);

} // namespace geo
