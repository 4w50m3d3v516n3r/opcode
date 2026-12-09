#include <cstdio>

namespace geo {
struct Point {
  int x, y;
};
Point origin() { return {1, 2}; }
} // namespace geo

int main() {
  Point p = geo::origin();
  std::printf("%d\n", p.x + p.y);
  return 0;
}
