#include <cstdio>

#include "shape.h"

int main() {
  Rect r{3, 4};
  std::printf("%d\n", area(r));
  return area(r) == 12 ? 0 : 1;
}
