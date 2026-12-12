struct Pair {
  int a, b;
};

int main() {
  using Number = long;
  auto [first, second] = Pair{1, 2};
  int total = 0;
  total += static_cast<int>(Number(first));
  return total == 1 && second == 2 ? 0 : 1;
}
