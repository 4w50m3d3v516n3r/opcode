#include <cstdio>

#include "units.h"

int main() {
  Units u;
  std::printf("%d %d\n", u.toMillis(3), u.scaled(1));
  return 0;
}
