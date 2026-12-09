#include <cstdio>

static long square(int v);

int main() {
  long s = square(30000);
  std::printf("%ld\n", s);
  return 0;
}

static long square(int v) { return v * v / 1000; }
