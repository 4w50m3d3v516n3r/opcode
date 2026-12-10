#include <cstdio>

#include "units.h"

int main() {
  Units u;
  auto convert = &Units::toMillis;
  std::printf("%d\n", (u.*convert)(3));
  return 0;
}
