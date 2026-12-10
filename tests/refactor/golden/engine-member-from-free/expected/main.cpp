#include <cstdio>

#include "shape.h"

int main() {
  geo::Rect r{3, 4};
  geo::Rect *p = &r;
  std::printf("%d %d\n", r.area(), p->area());
  return 0;
}
