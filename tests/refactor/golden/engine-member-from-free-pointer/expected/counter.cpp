#include "counter.h"

void Counter::bump(int by) {
  this->value_ += by;
  (*this).value_ += 0;
  Counter *same = this;
  (void)same;
}
