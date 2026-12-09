#pragma once

class Counter {
public:
  int next();

private:
  int value_ = 0;
};
