#pragma once

#include <string>

class Shape {
public:
  virtual ~Shape() = default;
  virtual double area() const = 0;
  virtual std::string name() const = 0;
};

class Circle : public Shape {
public:
  explicit Circle(double r) : r_(r) {}
  // The area, in square units.
  double area() const override;
  std::string name() const override { return "circle"; }
  void grow(double by) { r_ += by; }

private:
  double r_;
};
