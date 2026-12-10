#include <cstdio>

int steps(int from, int to) {
  int n = 0;
  while (from < to) {
    ++from;
    ++n;
  }
  return n;
}

int main() {
  std::printf("%d\n", steps(1, 4));
  return 0;
}
