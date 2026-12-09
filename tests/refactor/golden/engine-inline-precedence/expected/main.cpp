#include <cstdio>

int main() {
  int w = 3;
  int h = 4;
  std::printf("%d %d %d %d\n", (w + h) * 2, w + h + 1, 1 - (w + h), -(w + h));
  return 0;
}
