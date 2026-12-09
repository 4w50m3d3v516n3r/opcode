#include "shape.h"

struct Square : Shape {
  explicit Square(double s) : s_(s) {}
  double area() const override { return s_ * s_; }

private:
  double s_;
};

double square_area(double s) {
  Square q(s);
  return q.area();
}
