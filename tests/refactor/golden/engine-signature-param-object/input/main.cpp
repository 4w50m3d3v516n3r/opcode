#include <cstdio>

#include "geometry.h"

namespace geo {
int twice() { return label("t", 5, 6) * 2; }
} // namespace geo

int main() {
  int a = geo::label("a", 1, 2);
  int b = geo::label("b", 3, 4, 20);
  std::printf("%d %d %d\n", a, b, geo::twice());
  return 0;
}
