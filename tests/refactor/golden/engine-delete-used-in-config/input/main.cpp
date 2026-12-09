#include <cstdio>

void trace_line(const char *s) { std::printf("%s\n", s); }

int main() {
#ifdef TRACE
  trace_line("start");
#endif
  return 0;
}
