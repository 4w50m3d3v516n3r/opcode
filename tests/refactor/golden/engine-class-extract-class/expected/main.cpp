#include <cstdio>

#include "person.h"

int main() {
  Person p;
  p.name = "Ada";
  p.home.street = "1 Main St";
  Person *q = &p;
  q->home.city = "London";
  std::printf("%s / %s\n", p.home.address().c_str(), q->label().c_str());
  return 0;
}
