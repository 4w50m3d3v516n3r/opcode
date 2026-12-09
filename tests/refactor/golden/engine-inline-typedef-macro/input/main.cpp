#include <cstdio>

typedef long counter;

#define ZERO(name) counter name = 0

int main() {
  ZERO(hits);
  counter misses = 1;
  std::printf("%ld %ld\n", hits, misses);
  return 0;
}
