#include <cstdio>

#include "person.h"

int main() {
  Person p;
  p.name = "Ada";
  std::printf("%zu\n", p.name.size());
  return 0;
}
