#pragma once
#include "shape.h"

struct Circle : Shape {
  explicit Circle(double r) : r_(r) {}
  double surface() const override;

private:
  double r_;
};
