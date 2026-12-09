#include <cstdio>

#include "shape.h"

int main() {
  Rect r{3, 4};
  std::printf("%d\n", surface(r));
  return surface(r) == 12 ? 0 : 1;
}
