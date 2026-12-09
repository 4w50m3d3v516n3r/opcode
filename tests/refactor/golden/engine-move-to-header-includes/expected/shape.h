#pragma once
#include <cstdio>

struct Rect {
  int w = 0, h = 0;
  void print() const { std::printf("%d x %d\n", w, h); }
};
