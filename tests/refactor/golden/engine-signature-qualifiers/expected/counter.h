#pragma once

class Counter {
public:
  void add(int n);
  [[nodiscard]] int get() const noexcept;

private:
  int total_ = 0;
};
