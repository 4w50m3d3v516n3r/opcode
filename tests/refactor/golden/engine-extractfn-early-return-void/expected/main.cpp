#include <cstdio>

static bool rejected(int code) {
  if (code < 0) {
    std::printf("bad\n");
    return true;
  }
  return false;
}

static void report(int code) {
  if (rejected(code))
    return;
  std::printf("code %d\n", code);
}

int main() {
  report(-1);
  report(2);
  return 0;
}
