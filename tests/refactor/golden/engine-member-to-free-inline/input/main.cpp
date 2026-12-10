#include <cstdio>

#include "shape.h"

int main() {
  Rect r{3, 4};
  std::printf("%d\n", r.area());
  return 0;
}
