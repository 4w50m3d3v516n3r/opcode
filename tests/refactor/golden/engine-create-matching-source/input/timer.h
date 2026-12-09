#pragma once

#include <cstdio>

namespace clock {
struct Timer {
  explicit Timer(int start) : t(start) {}
  void tick() { ++t; }
  int t;
};

inline Timer start() { return Timer(0); }

inline void report(const Timer &timer) { std::printf("%d\n", timer.t); }

template <class T> T twice(T v) { return v + v; }

constexpr int kSeconds = 60;
constexpr int minutes(int s) { return s / kSeconds; }
} // namespace clock
