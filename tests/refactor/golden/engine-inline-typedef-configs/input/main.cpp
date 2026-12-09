#include <cstdio>

#ifdef WIDE
typedef long count_t;
#else
typedef int count_t;
#endif

int main() {
  count_t n = 3;
  std::printf("%d\n", static_cast<int>(n));
  return 0;
}
