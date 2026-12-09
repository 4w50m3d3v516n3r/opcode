#include <cstdio>

int main() {
  int w = 3;
  int scale = w * 2;
#ifdef VERBOSE
  std::printf("scale %d\n", scale);
#endif
  std::printf("%d\n", scale + 1);
  return 0;
}
