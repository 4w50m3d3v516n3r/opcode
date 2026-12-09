#pragma once

struct Rect {
  int w = 0, h = 0;
  int area() const { return w * h; }
};
