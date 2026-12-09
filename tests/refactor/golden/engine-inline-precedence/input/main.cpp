#include <cstdio>

int main() {
  int w = 3;
  int h = 4;
  int sum = w + h;
  std::printf("%d %d %d %d\n", sum * 2, sum + 1, 1 - sum, -sum);
  return 0;
}
