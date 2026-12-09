#include <cstdio>

static int finish(int x) {
  int y = x * 2;
  return y + 1;
}

static int parse(int x) {
  if (x < 0)
    return -1;
  return finish(x);
}

int main() {
  std::printf("%d %d\n", parse(-5), parse(5));
  return 0;
}
