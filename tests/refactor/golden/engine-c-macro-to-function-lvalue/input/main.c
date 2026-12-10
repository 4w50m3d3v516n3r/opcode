#include <stdio.h>

#include "math.h"

int main(void) {
  int n = 3;
  RESET(n);
  double d = SQUARE(1.5);
  int c = CLAMP(n * 10, 0, 20);
  printf("%d %f %d %s\n", SQUARE(n), d, c, STR(n));
  return 0;
}
