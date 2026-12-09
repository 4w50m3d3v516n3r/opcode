#include <cstdio>

struct Motor {
  int go(int speed, int boost = 0) { return speed + 1; }
};

template <typename T> int drive(T &t) { return t.go(5); }

int main() {
  Motor m;
  std::printf("%d %d\n", m.go(1), drive(m));
  return 0;
}
