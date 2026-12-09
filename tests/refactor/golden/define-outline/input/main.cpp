#include <cstdio>

#include "counter.h"

int main() {
  Counter c;
  c.next();
  std::printf("%d\n", c.next());
  return 0;
}
