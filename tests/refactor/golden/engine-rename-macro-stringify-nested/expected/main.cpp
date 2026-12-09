#include <cassert>
#include <cstdio>

#define NAMED(x) #x
#define SHOW(x) std::printf("%s = %d\n", NAMED(x), (x))

static int amount = 21;

int main() {
  assert(amount > 0);
  SHOW(amount);
  return 0;
}
