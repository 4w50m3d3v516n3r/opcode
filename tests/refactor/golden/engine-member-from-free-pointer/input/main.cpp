#include <cstdio>

#include "counter.h"

int main() {
  Counter k;
  Counter *p = &k;
  bump(&k);
  bump(&k, 2);
  bump(p, 3);
  std::printf("%d\n", k.value());
  return 0;
}
