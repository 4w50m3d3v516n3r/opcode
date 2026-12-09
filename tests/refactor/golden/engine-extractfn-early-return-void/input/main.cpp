#include <cstdio>

static void report(int code) {
  if (code < 0) {
    std::printf("bad\n");
    return;
  }
  std::printf("code %d\n", code);
}

int main() {
  report(-1);
  report(2);
  return 0;
}
