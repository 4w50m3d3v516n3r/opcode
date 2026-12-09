#include <cstdio>

enum Mode { Fast, Slow };

int main() {
  Mode m = Slow;
  std::printf("%d\n", m == Slow);
  return 0;
}
