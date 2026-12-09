#pragma once

struct Point {
  int x;
  int y;
};

class Shape {
public:
  virtual ~Shape() = default;
  virtual int draw(const Point &at, int color) const = 0;
};

class Square : public Shape {
public:
  int draw(const Point &at, int color) const override;
};
