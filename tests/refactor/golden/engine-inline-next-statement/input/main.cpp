#include <cstdio>

static int counter = 0;
static int next() { return ++counter; }

int main() {
  int n = next();
  std::printf("%d\n", n);
  std::printf("%d\n", next());
  return 0;
}
