#include <stdio.h>

int main(void) {
  const char *name = "world";
  int len = 5;
  int padded = len + 2;
  printf("%s %d\n", name, padded * 2);
  return 0;
}
