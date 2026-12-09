#include <cstdio>

int sum(int a, int b) {
  int bounds = 1;
  return a + b + bounds;
}

int main() {
  std::printf("%d\n", sum(1, 2));
  return 0;
}
