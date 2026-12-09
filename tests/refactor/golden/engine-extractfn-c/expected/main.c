#include <stdio.h>

static void sum_squares(int n, int *total) {
  for (int i = 1; i <= n; ++i)
    (*total) += i * i;
}

int main(void) {
  int total = 0, n = 4;
  sum_squares(n, &total);
  printf("%d\n", total);
  return 0;
}
