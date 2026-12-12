int main() {
  int total = 0;
  enum { Step = 3 };
  total += Step;
  return total == 3 ? 0 : 1;
}
