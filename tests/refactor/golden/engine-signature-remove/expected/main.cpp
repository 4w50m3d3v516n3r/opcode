#include <cstdio>

static int calls = 0;
static int next() { return ++calls; }

static int twice(int v) { return 2 * v; }

int main() {
  int a = twice(4);
  int b = twice(a);
  std::printf("%d %d %d\n", a, b, calls);
  return 0;
}
