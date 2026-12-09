#pragma once

class Counter {
public:
  void add() { ++n_; }
  // Resets the count.
  void reset();
  int value() const { return n_; }

private:
  int n_ = 0;
};
