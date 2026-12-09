#include <cstdio>

static int parse(int x) {
  if (x < 0)
    return -1;
  int y = x * 2;
  return y + 1;
}

int main() {
  std::printf("%d %d\n", parse(-5), parse(5));
  return 0;
}
