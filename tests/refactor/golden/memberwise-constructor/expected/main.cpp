#include <cstdio>

class Point {
  int x_;
  int y_;

public:
  Point(int x, int y) : x_(x), y_(y) {}
  int sum() const { return x_ + y_; }
};

int main() {
  std::printf("%d\n", 3);
  return 0;
}
