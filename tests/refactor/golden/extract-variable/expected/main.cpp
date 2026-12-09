#include <cstdio>

int main() {
  int price = 7, quantity = 6;
  auto placeholder = price * quantity;
  int total = placeholder + 3;
  std::printf("%d\n", total);
  return 0;
}
