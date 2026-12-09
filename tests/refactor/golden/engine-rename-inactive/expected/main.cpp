#include <cstdio>

#include "log.h"

int main() {
  log_line("a");
#ifdef LEGACY_API
  std::printf("lines so far: %d\n", log_count());
#endif
  std::printf("%d\n", line_count());
  return 0;
}
