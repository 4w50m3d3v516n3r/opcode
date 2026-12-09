#pragma once

template <class T> class Crate {
public:
  explicit Crate(T v) : v_(v) {}
  T get() const { return v_; }

private:
  T v_;
};

template <> class Crate<bool> {
public:
  explicit Crate(bool v) : v_(v) {}
  const char *get() const { return v_ ? "yes" : "no"; }

private:
  bool v_;
};

template <class T> Crate<T> boxed(T v) { return Crate<T>(v); }
