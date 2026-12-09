#include <cstdio>

#include "shape.h"

int main() {
  { Shape s; std::puts(Shape::kind()); }
  return 0;
}
