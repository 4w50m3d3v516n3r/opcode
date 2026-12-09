#include <cstdio>

#include "geometry.h"

int main() {
  int a = scale(2, 3);
  int b = scale(a, 10);
  std::printf("%d %d\n", a, b);
  return 0;
}
