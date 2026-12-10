#include <cstdio>

#include "person.h"

int main() {
  Person p;
  p.name = "Ada";
  p.street = "1 Main St";
  Person *q = &p;
  q->city = "London";
  std::printf("%s / %s\n", p.address().c_str(), q->label().c_str());
  return 0;
}
