#pragma once

#include "shape.h"

struct Circle : Shape {
  explicit Circle(double r) : r(r) {}
  double area(int digits, double factor) const override;
  double r;
};
