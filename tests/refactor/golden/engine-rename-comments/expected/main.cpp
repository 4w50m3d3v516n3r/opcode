#include <cstdio>

// sum: the running sum.
static int sum = 0;

int main() {
  sum += 5; // add to sum
  std::printf("total=%d\n", sum);
  return 0;
}
