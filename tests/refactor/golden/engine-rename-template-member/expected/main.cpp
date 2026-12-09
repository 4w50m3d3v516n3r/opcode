#include <cstdio>

#include "box.h"

int main() {
  Box<int> a(4);
  Box<bool> b(true);
  auto c = boxed(2.5);
  std::printf("%d %s %.1f\n", a.value(), b.get(), c.value());
  return 0;
}
