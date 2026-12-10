#include <cstdio>

static int limit = 10;

static int clamp(int v) { return v > limit ? limit : v; }

int main() {
  std::printf("%d\n", clamp(42));
  return 0;
}
