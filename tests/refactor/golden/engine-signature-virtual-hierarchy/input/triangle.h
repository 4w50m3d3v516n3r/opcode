#pragma once

#include "shape.h"

struct Triangle : Shape {
  explicit Triangle(double b) : b(b) {}
  double area(double scale) const override;
  double b;
};
