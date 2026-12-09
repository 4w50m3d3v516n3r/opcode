#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }

static void show_twice(int n) {
  std::printf("%d %d\n", n, n);
}

int main() {
  show_twice(next());
  return 0;
}
