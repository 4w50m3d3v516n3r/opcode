#include "counter.h"

#include <cstdio>

int main() {
  Counter c;
  c.add();
  std::printf("%d\n", c.value());
  return 0;
}
