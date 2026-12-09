#include <cstdio>

#include "box.h"

int main() {
  Crate<int> a(4);
  Crate<bool> b(true);
  auto c = boxed(2.5);
  std::printf("%d %s %.1f\n", a.get(), b.get(), c.get());
  return 0;
}
