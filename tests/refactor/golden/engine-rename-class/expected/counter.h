#pragma once

template <class T> struct Describe {
  static const char *name() { return "value"; }
};

class Tally {
public:
  Tally() = default;
  explicit Tally(int start) : value_(start) {}
  ~Tally() { ++destroyed; }
  int next() { return ++value_; }
  static int destroyed;

private:
  int value_ = 0;
};

template <> struct Describe<Tally> {
  static const char *name() { return "Counter"; }
};
