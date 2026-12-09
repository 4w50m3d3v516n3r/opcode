#include <cstdio>

#include "log.h"

int main() {
  log_line("a");
#ifdef TRACE
  std::printf("lines so far: %d\n", line_count());
#endif
  log_line("b");
  std::printf("%d\n", line_count());
  return 0;
}
