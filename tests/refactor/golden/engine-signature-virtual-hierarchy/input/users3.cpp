#include "circle.h"
#include "square.h"
#include "triangle.h"

double users3(const Shape *p) {
  Circle c(3.0);
  Square s(4.0);
  double total = 0;
  total += c.area(1.0);
  total += s.area(0.5);
  total += p->area(3.0 + 0);
  total += c.area(2.0);
  total += s.area(1.5);
  total += p->area(3.0 + 1);
  total += c.area(3.0);
  total += s.area(2.5);
  total += p->area(3.0 + 2);
  total += c.area(4.0);
  total += s.area(3.5);
  total += p->area(3.0 + 3);
  total += c.area(5.0);
  total += s.area(4.5);
  total += p->area(3.0 + 4);
  total += c.area(6.0);
  total += s.area(5.5);
  total += p->area(3.0 + 5);
  return total;
}
