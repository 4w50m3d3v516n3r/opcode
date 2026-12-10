#include "point.h"
#include <stdlib.h>

struct Point {
  int x, y;
};

struct Point *point_create(void) { return calloc(1, sizeof(struct Point)); }

void point_destroy(struct Point *p) { free(p); }

int point_sum(const struct Point *p) { return p->x + p->y; }
