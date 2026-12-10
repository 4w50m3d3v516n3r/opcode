#include <stdio.h>

static int counter(void) { return 7; }

int main(void) {
  printf("%d %d\n", counter(), counter() + 1);
  return 0;
}
