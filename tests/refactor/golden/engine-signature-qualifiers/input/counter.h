#pragma once

class Counter {
public:
  void add(int n);
  int get();

private:
  int total_ = 0;
};
