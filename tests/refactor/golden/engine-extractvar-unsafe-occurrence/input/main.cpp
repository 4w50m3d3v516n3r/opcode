#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }

int main() {
  int a = next() * 2;
  int b = next() * 2;
  std::printf("%d %d\n", a, b);
  return 0;
}
