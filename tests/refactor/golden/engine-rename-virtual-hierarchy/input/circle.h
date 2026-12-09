#pragma once
#include "shape.h"

struct Circle : Shape {
  explicit Circle(double r) : r_(r) {}
  double area() const override;

private:
  double r_;
};
