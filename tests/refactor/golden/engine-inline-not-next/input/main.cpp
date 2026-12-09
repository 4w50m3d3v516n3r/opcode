#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }

int main() {
  int n = next();
  next();
  std::printf("%d\n", n);
  return 0;
}
