#include <cstdio>

#include "shape.h"

int main() {
  Rect r;
  r.w = 3;
  r.h = 4;
  std::printf("%d %d\n", r.area(), perimeter(r));
  return 0;
}
