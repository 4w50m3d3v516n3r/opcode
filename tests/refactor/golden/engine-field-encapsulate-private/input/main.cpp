class Counter {
public:
  void bump() { ++count; }

private:
  int count = 0;
};

int main() {
  Counter c;
  c.bump();
  return 0;
}
