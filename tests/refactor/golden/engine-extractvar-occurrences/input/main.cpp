#include <cstdio>

int main() {
  int price = 7;
  int quantity = 3;
  int shipping = 5;
  int total = price * quantity + shipping;
  std::printf("%d %d\n", total, price * quantity);
  return 0;
}
