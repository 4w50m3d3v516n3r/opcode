#include <cstdio>

static int limit = 10;

int clamp(int n) { return n > limit ? limit : n; }

int main() {
  std::printf("%d\n", clamp(42));
  return 0;
}
