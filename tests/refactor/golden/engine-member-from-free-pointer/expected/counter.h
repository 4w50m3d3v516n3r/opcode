#pragma once

class Counter {
public:
  int value() const { return value_; }
  int value_ = 0;

private:
  int secret_ = 0;
public:
  /// Adds to the counter.
  void bump(int by = 1);
};
