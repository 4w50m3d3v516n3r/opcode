#include <cstdio>

#include "shape.h"

int main() {
  Circle c(2);
  c.grow(1);
  std::printf("%s %f\n", c.name().c_str(), c.area());
  return 0;
}
