#include <cstdio>

#include "circle.h"
#include "square.h"
#include "triangle.h"

double users1(const Shape *p);
double users2(const Shape *p);
double users3(const Shape *p);

static double through(const Shape &s) { return s.area(3, 2.0); }

int main() {
  Triangle t(4.0);
  Circle c(1.0);
  double sum = users1(&t) + users2(&c) + users3(&t);
  sum += through(t) + through(c) + t.area(3, 0.5);
  std::printf("%.3f\n", sum);
  return 0;
}
