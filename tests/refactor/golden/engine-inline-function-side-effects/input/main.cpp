#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }
static int square(int v) { return v * v; }

int main() {
  std::printf("%d\n", square(next()));
  return 0;
}
