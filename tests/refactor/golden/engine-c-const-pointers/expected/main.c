#include <stdio.h>

#include "stats.h"

int main(void) {
  int v[3] = {1, 2, 3};
  int calls = 0;
  printf("%d %d\n", sum(v, 3, &calls), calls);
  return 0;
}
