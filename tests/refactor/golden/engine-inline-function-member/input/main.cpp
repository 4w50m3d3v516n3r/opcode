struct Counter {
  int n = 0;
  int doubled() const { return 2 * n; }
};

int main() {
  Counter c;
  return c.doubled();
}
