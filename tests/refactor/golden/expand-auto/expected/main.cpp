#include <cstdio>

struct Point {
  int x, y;
};
Point origin() { return {1, 2}; }

int main() {
  Point p = origin();
  std::printf("%d\n", p.x + p.y);
  return 0;
}
