#include <cstdio>

int main() {
  int x = 2;
  int y = x * 3;
  {
    int x = 10;
    std::printf("%d %d\n", x, y);
  }
  return 0;
}
