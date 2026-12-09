#pragma once

struct Shape {
  virtual ~Shape() = default;
  // The area, scaled.
  virtual double area(double scale) const = 0;
};
