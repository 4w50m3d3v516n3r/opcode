#include <cstdio>

static int pick(long a, int b) { return static_cast<int>(a) + b; }
static int pick(int a) { return -a; }

int main() {
  std::printf("%d %d\n", pick(1, 2), pick(3));
  return 0;
}
