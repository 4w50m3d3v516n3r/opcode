#include <cstdio>

// total: the running sum.
static int total = 0;

int main() {
  total += 5; // add to total
  std::printf("total=%d\n", total);
  return 0;
}
