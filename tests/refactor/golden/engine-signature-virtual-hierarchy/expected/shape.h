#pragma once

struct Shape {
  virtual ~Shape() = default;
  // The area, scaled.
  virtual double area(int digits, double factor) const = 0;
};
