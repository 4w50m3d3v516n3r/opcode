#include "point.h"

void reset(int &v) { v = 0; }

int main() {
  Point p;
  int *px = &p.x;
  reset(p.x);
  return *px;
}
