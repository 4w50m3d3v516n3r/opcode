#pragma once

class Counter {
public:
  int next() {
    return ++value_;
  }

private:
  int value_ = 0;
};
