#include <cstdio>

#include "person.h"

int main() {
  Person p;
  p.setName("Ada");
  std::printf("%zu\n", p.getName().size());
  return 0;
}
