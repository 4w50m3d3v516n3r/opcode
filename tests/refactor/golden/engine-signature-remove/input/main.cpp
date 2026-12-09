#include <cstdio>

static int calls = 0;
static int next() { return ++calls; }

static int twice(int v, int unused) { return 2 * v; }

int main() {
  int a = twice(4, 0);
  int b = twice(a, next());
  std::printf("%d %d %d\n", a, b, calls);
  return 0;
}
