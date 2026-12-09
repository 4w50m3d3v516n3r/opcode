#pragma once

// A rectangle.
struct Rect {
  int w = 0, h = 0;
  int area() const;
};

int perimeter(const Rect &r);
