#include <cstdio>

#include "counter.h"

int main() {
  Counter k;
  Counter *p = &k;
  k.bump();
  k.bump(2);
  p->bump(3);
  std::printf("%d\n", k.value());
  return 0;
}
