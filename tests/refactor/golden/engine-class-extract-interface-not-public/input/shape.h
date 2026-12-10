#pragma once

#include <string>

class Circle {
public:
  explicit Circle(double r) : r_(r) {}
  // The area, in square units.
  double area() const;
  std::string name() const { return "circle"; }
  void grow(double by) { r_ += by; }

private:
  double r_;
};
