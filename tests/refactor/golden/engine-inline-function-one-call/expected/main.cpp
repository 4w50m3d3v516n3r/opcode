#include <cstdio>

static int twice(int v) { return 2 * v; }

int main() {
  std::printf("%d %d\n", twice(1), 2 * 2);
  return 0;
}
