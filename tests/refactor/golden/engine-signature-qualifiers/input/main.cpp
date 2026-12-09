#include <cstdio>

#include "counter.h"

int main() {
  Counter c;
  c.add(3);
  std::printf("%d\n", c.get());
  return 0;
}
