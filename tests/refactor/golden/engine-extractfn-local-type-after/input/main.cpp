int main() {
  int total = 0;
  enum Step { One = 1 };
  total += One;
  Step last = One;
  return total == last ? 0 : 1;
}
