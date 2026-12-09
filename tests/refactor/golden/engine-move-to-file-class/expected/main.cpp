#include <cstdio>

#include "shapes.h"
#include "rect.h"

int main() {
  Rect r;
  r.w = 2;
  r.h = 5;
  std::printf("%d %d\n", r.area(), perimeter(r));
  return 0;
}
