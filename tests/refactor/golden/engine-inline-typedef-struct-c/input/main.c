#include <stdio.h>

typedef struct Point {
  int x, y;
} Point;

static int sum(Point p) { return p.x + p.y; }

int main(void) {
  Point p = {1, 2};
  printf("%d\n", sum(p));
  return 0;
}
