static void addStep(int &total) {
  enum { Step = 3 };
  total += Step;
}

int main() {
  int total = 0;
  addStep(total);
  return total == 3 ? 0 : 1;
}
