#include <cstdio>

static int twice(int v) { return 2 * v; }

int main() {
  int (*f)(int) = twice;
  std::printf("%d %d\n", twice(1), f(2));
  return 0;
}
