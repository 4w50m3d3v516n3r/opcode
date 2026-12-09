#pragma once

#include "shape.h"

struct Circle : Shape {
  explicit Circle(double r) : r(r) {}
  double area(double scale) const override;
  double r;
};
