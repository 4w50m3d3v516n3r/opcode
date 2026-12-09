#include <cstdio>

int twice(int x);

int main() {
  std::printf("%d\n", twice(21));
  return 0;
}

int twice(int x) { return x * 2; }
