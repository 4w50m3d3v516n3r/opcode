#pragma once

#include "shape.h"

struct Square : Shape {
  explicit Square(double s) : s(s) {}
  double area(int digits, double factor) const override;
  double s;
};
