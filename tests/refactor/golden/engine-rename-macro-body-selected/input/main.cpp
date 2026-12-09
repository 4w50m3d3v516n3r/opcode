#include <cstdio>

static int counter = 0;

#define BUMP() (++counter)

int main() {
  BUMP();
  BUMP();
  std::printf("%d\n", counter);
  return 0;
}
