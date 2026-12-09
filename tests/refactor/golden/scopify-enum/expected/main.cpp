#include <cstdio>

enum class Mode { Fast, Slow };

int main() {
  Mode m = Mode::Slow;
  std::printf("%d\n", m == Mode::Slow);
  return 0;
}
