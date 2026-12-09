#include <cstdio>

// The square of v.
static int square(int v) { return v * v; }

int main() {
  int a = 3;
  std::printf("%d %d %d\n", square(a), square(a + 1) * 2, -square(a));
  return 0;
}
