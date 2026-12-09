#include <cstdio>

class Point {
  int x_;
  int y_;

public:
  int sum() const { return x_ + y_; }
};

int main() {
  std::printf("%d\n", 3);
  return 0;
}
