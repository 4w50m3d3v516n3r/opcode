int main() {
  int i = 0;
  for (; i < 10; ++i) {
    if (i == 3)
      break;
  }
  return i == 3 ? 0 : 1;
}
