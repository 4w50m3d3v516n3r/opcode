#include <cstdio>

#pragma once

struct Shape {
  virtual ~Shape();
  static const char *kind() { return "shape"; }
};
