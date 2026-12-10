#include <cstdio>

static int twice(int v) { return 2 * v; }

int main() {
  int (*op)(int) = twice;
  std::printf("%d %d\n", twice(2), op(3));
  return 0;
}
