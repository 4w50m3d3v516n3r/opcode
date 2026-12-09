#include <stdio.h>

int main(void) {
  const char *name = "world";
  int len = 5;
  printf("%s %d\n", name, (len + 2) * 2);
  return 0;
}
