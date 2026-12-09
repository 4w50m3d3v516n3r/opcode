#include "counter.h"

void bump(Counter *c, int by) {
  c->value_ += by;
  (*c).value_ += 0;
  Counter *same = c;
  (void)same;
}
