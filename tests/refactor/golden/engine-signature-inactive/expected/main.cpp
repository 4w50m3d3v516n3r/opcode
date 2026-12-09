#include <cstdio>

static int mix(int b, int a) { return 10 * a + b; }

int main() {
  int v = mix(2, 1);
#ifdef VERBOSE
  std::printf("%d\n", mix(3, 4));
#endif
  std::printf("%d\n", v);
  return 0;
}
