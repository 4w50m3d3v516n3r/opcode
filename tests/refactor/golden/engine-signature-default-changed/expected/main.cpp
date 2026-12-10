#include <cstdio>

static int step(int v, int by = 2) { return v + by; }

int main() {
  std::printf("%d %d\n", step(5, 1), step(5, 3));
  return 0;
}
