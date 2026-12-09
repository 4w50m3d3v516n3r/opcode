#pragma once

#include <cstdio>

namespace clock {
struct Timer {
  explicit Timer(int start);
  void tick();
  int t;
};

Timer start();

void report(const Timer &timer);

template <class T> T twice(T v) { return v + v; }

constexpr int kSeconds = 60;
constexpr int minutes(int s) { return s / kSeconds; }
} // namespace clock
