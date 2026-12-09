#include <cstdio>

static int compute(int a, int b) {
  int product = a * b;
  product += 1;
  return product;
}

int main() {
  int a = 6, b = 7;
  int product = compute(a, b);
  std::printf("%d\n", product);
  return 0;
}
