#include <cstdio>

#include "units.h"

int main() {
  units::Units u;
  units::Units *p = &u;
  std::printf("%d %d %d\n", u.toMillis(1), p->toMillis(2), u.twice(3));
  return 0;
}
