#pragma once

struct Shape {
  virtual ~Shape() = default;
  virtual double surface() const = 0;
};
