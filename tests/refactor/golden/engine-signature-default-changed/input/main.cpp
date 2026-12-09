#include <cstdio>

static int step(int v, int by = 1) { return v + by; }

int main() {
  std::printf("%d %d\n", step(5), step(5, 3));
  return 0;
}
