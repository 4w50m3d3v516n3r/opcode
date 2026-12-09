#include <cstdio>

#include "counter.h"

int main() {
  {
    Tally a;
    Tally b(10);
    std::printf("%d %d %s\n", a.next(), b.next(), Describe<Tally>::name());
  }
  std::printf("%d\n", Tally::destroyed);
  return 0;
}
