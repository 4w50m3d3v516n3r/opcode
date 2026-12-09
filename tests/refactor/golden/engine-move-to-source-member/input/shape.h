#pragma once

struct Rect {
  int w = 0, h = 0;
  // The area in square units.
  int area() const { return w * h; }
};

int perimeter(const Rect &r);
