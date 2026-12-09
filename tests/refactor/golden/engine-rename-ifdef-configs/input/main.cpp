#include <cstdio>

#include "log.h"

int main() {
  log_line("a");
#ifdef TRACE
  std::printf("lines so far: %d\n", log_count());
#endif
  log_line("b");
  std::printf("%d\n", log_count());
  return 0;
}
