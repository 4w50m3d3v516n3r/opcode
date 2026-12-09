#include <stdio.h>

static int counter(int start) { return 7; }

int main(void) {
  printf("%d %d\n", counter(7), counter(7) + 1);
  return 0;
}
