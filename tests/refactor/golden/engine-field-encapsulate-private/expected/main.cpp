class Counter {
public:
  void bump() { ++count_; }

private:
  int count_ = 0;
public:
  int count() const { return count_; }
};

int main() {
  Counter c;
  c.bump();
  return 0;
}
