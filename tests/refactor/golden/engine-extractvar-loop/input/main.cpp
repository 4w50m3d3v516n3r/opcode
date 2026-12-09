int main() {
  int limit = 3, i = 0;
  while (i < limit * 2)
    ++i;
  return i == 6 ? 0 : 1;
}
