#include <cstdio>

static int limit = 10;
static int capped(int v) { return v < limit ? v : limit; }

int main() {
  int limit = 3;
  std::printf("%d\n", capped(limit + 20));
  return 0;
}
