#include <cstdio>

static void report(const char *label, int value) {
  std::printf("%s", label);
  std::printf(" = %d\n", value);
}

int main() {
  int total = 7;
  report("total", total);
  return 0;
}
