#include <cstdio>

#include "shapes.h"

int main() {
  Square sq;
  const Shape &s = sq;
  std::printf("%d %d\n", s.draw(1, 2, 3), sq.draw(4, 5, 6));
  return 0;
}
