#pragma once

int twice(int v);

template <class T> int call(T t) { return twice(t); }
