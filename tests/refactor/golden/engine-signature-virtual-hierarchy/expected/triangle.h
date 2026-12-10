#pragma once

#include "shape.h"

struct Triangle : Shape {
  explicit Triangle(double b) : b(b) {}
  double area(int digits, double factor) const override;
  double b;
};
