#include <cstdio>

#include "shape.h"

int main() {
  geo::Rect r;
  r.w = 3;
  r.h = 4;
  std::printf("%d\n", geo::area(r));
  return 0;
}
