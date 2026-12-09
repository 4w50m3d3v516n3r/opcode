#include <cstdio>

#pragma once

struct Shape {
  virtual ~Shape() { std::puts("gone"); }
  static const char *kind() { return "shape"; }
};
