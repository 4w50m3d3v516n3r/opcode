#include <stdio.h>

int main(void) {
  int total = 0, n = 4;
  for (int i = 1; i <= n; ++i)
    total += i * i;
  printf("%d\n", total);
  return 0;
}
