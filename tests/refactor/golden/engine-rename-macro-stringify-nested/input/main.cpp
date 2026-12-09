#include <cassert>
#include <cstdio>

#define NAMED(x) #x
#define SHOW(x) std::printf("%s = %d\n", NAMED(x), (x))

static int value = 21;

int main() {
  assert(value > 0);
  SHOW(value);
  return 0;
}
