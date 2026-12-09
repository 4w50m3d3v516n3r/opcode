#include <stdarg.h>
#include <stdio.h>

static int sum(int count, ...) {
  va_list ap;
  va_start(ap, count);
  int s = 0;
  for (int i = 0; i < count; ++i)
    s += va_arg(ap, int);
  va_end(ap);
  return s;
}

int main(void) {
  printf("%d %d\n", sum(2, 1, 2), sum(3, 4, 5, 6));
  return 0;
}
