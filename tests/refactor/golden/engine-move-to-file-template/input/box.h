#pragma once

template <class T> struct Box {
  T v;
  T get() const;
};

template <class T> T Box<T>::get() const { return v; }

inline int unbox(const Box<int> &b) { return b.get(); }
