#include <cstdio>

template <typename T> T twice_plus_one(T x) {
  auto &&sum = x + x;
  return sum + 1;
}

int main() {
  std::printf("%d\n", twice_plus_one(4));
  return 0;
}
