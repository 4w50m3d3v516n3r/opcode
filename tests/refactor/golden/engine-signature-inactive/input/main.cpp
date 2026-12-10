#include <cstdio>

static int mix(int a, int b) { return 10 * a + b; }

int main() {
  int v = mix(1, 2);
#ifdef VERBOSE
  std::printf("%d\n", mix(3, 4));
#endif
  std::printf("%d\n", v);
  return 0;
}
