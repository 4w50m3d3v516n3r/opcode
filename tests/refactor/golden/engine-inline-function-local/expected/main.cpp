#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }

int main() {
  {
    int n = next();
    std::printf("%d %d\n", n, n);
  }
  return 0;
}
