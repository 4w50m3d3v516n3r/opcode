#include <cstdio>

struct Range {
  int lo, hi;
};

int clamp(int v, int lo, int hi) { return v < lo ? lo : v > hi ? hi : v; }

int main() {
  std::printf("%d\n", clamp(7, 1, 5));
  return 0;
}
