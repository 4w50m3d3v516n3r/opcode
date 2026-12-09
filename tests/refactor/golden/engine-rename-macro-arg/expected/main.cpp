#include <cstdio>

#define TWICE(x) ((x) + (x))

static int amount = 21;

int main() {
  std::printf("%d\n", TWICE(amount));
  return 0;
}
