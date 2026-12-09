#include <cstdio>

#include "fixed.h"

int main() {
  Fixed f(7);
  const Base &b = f;
  std::printf("%d\n", b.value());
  return 0;
}
