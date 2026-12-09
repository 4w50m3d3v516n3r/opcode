#pragma once

template <class T> class Box {
public:
  explicit Box(T v) : v_(v) {}
  T value() const { return v_; }

private:
  T v_;
};

template <> class Box<bool> {
public:
  explicit Box(bool v) : v_(v) {}
  const char *get() const { return v_ ? "yes" : "no"; }

private:
  bool v_;
};

template <class T> Box<T> boxed(T v) { return Box<T>(v); }
