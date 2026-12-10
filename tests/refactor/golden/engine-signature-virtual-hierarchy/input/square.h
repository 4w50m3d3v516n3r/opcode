#pragma once

#include "shape.h"

struct Square : Shape {
  explicit Square(double s) : s(s) {}
  double area(double scale) const override;
  double s;
};
