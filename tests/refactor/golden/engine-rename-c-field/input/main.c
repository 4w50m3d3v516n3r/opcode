#include <stdio.h>

#include "point.h"

int main(void) {
  struct point p = {.x = 2, .y = 5};
  printf("%d\n", manhattan(p));
  return 0;
}
