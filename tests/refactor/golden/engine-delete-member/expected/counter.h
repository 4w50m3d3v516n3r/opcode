#pragma once

class Counter {
public:
  void add() { ++n_; }
  int value() const { return n_; }

private:
  int n_ = 0;
};
