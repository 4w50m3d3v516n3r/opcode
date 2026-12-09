#include <cstdio>

static int twice(int v) { return 2 * v; }
#define TWICE_OF(x) twice(x)

int main() {
  std::printf("%d %d\n", twice(2), TWICE_OF(3));
  return 0;
}
