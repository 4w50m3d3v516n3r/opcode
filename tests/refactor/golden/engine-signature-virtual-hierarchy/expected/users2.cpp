#include "circle.h"
#include "square.h"
#include "triangle.h"

double users2(const Shape *p) {
  Circle c(2.0);
  Square s(3.0);
  double total = 0;
  total += c.area(3, 1.0);
  total += s.area(3, 0.5);
  total += p->area(3, 2.0 + 0);
  total += c.area(3, 2.0);
  total += s.area(3, 1.5);
  total += p->area(3, 2.0 + 1);
  total += c.area(3, 3.0);
  total += s.area(3, 2.5);
  total += p->area(3, 2.0 + 2);
  total += c.area(3, 4.0);
  total += s.area(3, 3.5);
  total += p->area(3, 2.0 + 3);
  total += c.area(3, 5.0);
  total += s.area(3, 4.5);
  total += p->area(3, 2.0 + 4);
  total += c.area(3, 6.0);
  total += s.area(3, 5.5);
  total += p->area(3, 2.0 + 5);
  return total;
}
