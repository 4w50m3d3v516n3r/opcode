#include <cstdio>

#define SHOW(x) std::printf(#x " = %d\n", (x))

static int value = 21;

int main() {
  SHOW(value);
  return 0;
}
