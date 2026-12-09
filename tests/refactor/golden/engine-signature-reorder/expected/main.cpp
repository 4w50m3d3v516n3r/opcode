#include <cstdio>

#include "geometry.h"

int main() {
  int a = scale(3, 2);
  int b = scale(10, a);
  std::printf("%d %d\n", a, b);
  return 0;
}
