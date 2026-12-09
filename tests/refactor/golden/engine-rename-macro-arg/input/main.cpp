#include <cstdio>

#define TWICE(x) ((x) + (x))

static int value = 21;

int main() {
  std::printf("%d\n", TWICE(value));
  return 0;
}
