#pragma once

class Counter {
public:
  int value() const { return value_; }
  int value_ = 0;

private:
  int secret_ = 0;
};

/// Adds to the counter.
void bump(Counter *c, int by = 1);
