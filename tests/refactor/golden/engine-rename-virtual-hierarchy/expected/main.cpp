#include <cstdio>

#include "circle.h"

double square_area(double s);

double total(const Shape &a, const Shape &b) { return a.surface() + b.surface(); }

int main() {
  Circle c(2.0);
  std::printf("%.1f %.1f\n", total(c, c), square_area(3.0));
  return 0;
}
