#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }

int main() {
  std::printf("%d\n", next());
  std::printf("%d\n", next());
  return 0;
}
