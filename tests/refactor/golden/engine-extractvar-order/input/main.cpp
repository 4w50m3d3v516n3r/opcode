static int base = 1;
static int bump() { return base += 10; }

int main() {
  int r = (bump(), base * 2);
  return r > 0 ? 0 : 1;
}
