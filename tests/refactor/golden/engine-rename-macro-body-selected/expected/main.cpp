#include <cstdio>

static int hits = 0;

#define BUMP() (++hits)

int main() {
  BUMP();
  BUMP();
  std::printf("%d\n", hits);
  return 0;
}
