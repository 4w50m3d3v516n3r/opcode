#pragma once

namespace geo {

namespace shapes {
struct Rect {
  int w = 0, h = 0;
};
} // namespace shapes

int area(const shapes::Rect &r);

} // namespace geo
