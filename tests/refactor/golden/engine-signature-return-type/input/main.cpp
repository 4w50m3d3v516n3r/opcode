#include <cstdio>

static int square(int v);

int main() {
  long s = square(30000);
  std::printf("%ld\n", s);
  return 0;
}

static int square(int v) { return v * v / 1000; }
