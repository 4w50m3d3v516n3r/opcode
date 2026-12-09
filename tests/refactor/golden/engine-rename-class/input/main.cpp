#include <cstdio>

#include "counter.h"

int main() {
  {
    Counter a;
    Counter b(10);
    std::printf("%d %d %s\n", a.next(), b.next(), Describe<Counter>::name());
  }
  std::printf("%d\n", Counter::destroyed);
  return 0;
}
