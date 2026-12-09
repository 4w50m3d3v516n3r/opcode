#include <cstdio>

int main() {
  int price = 7;
  int quantity = 3;
  int shipping = 5;
  auto subtotal = price * quantity;
  int total = subtotal + shipping;
  std::printf("%d %d\n", total, subtotal);
  return 0;
}
