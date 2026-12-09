#pragma once

template <class T> struct Describe {
  static const char *name() { return "value"; }
};

class Counter {
public:
  Counter() = default;
  explicit Counter(int start) : value_(start) {}
  ~Counter() { ++destroyed; }
  int next() { return ++value_; }
  static int destroyed;

private:
  int value_ = 0;
};

template <> struct Describe<Counter> {
  static const char *name() { return "Counter"; }
};
