#include <cstdio>

#include "shape.h"

int main() {
  geo::Rect r{3, 4};
  geo::Rect *p = &r;
  std::printf("%d %d\n", geo::area(r), area(*p));
  return 0;
}
