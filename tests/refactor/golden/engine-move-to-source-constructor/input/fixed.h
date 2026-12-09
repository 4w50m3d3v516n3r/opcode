#pragma once

struct Base {
  virtual ~Base() = default;
  virtual int value() const = 0;
};

struct Fixed : Base {
  explicit Fixed(int v) : v_(v) {}
  int value() const override { return v_; }
  int v_;
};
