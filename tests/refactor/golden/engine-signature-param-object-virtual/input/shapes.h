#pragma once

class Shape {
public:
  virtual ~Shape() = default;
  virtual int draw(int x, int y, int color) const = 0;
};

class Square : public Shape {
public:
  int draw(int x, int y, int color) const override;
};
