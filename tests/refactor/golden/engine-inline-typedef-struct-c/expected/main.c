#include <stdio.h>

struct Point {
  int x, y;
};

static int sum(struct Point p) { return p.x + p.y; }

int main(void) {
  struct Point p = {1, 2};
  printf("%d\n", sum(p));
  return 0;
}
