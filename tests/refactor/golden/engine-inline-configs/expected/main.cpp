#include <cstdio>

int main() {
  int w = 3;
#ifdef VERBOSE
  std::printf("scale %d\n", w * 2);
#endif
  std::printf("%d\n", w * 2 + 1);
  return 0;
}
