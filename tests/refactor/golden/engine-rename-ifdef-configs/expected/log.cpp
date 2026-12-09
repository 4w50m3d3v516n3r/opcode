#include "log.h"

#include <cstdio>

static int lines = 0;

int line_count() { return lines; }

void log_line(const char *s) {
#ifdef TRACE
  std::printf("trace: %s\n", s);
#endif
  ++lines;
}
