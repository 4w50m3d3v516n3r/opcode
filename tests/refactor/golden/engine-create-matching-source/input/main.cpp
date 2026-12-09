#include "timer.h"

int main() {
  clock::Timer t(clock::twice(clock::minutes(120)));
  t.tick();
  clock::report(clock::start());
  clock::report(t);
  return 0;
}
