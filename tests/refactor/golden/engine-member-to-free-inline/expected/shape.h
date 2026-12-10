#pragma once

struct Rect {
  int w = 0, h = 0;
};

inline int area(const Rect &rect) { return rect.w * rect.h; }
