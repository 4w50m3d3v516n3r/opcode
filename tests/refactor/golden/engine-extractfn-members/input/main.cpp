struct Counter {
  int count_ = 0;
  void add(int step) {
    count_ += step;
  }
};

int main() {
  Counter c;
  c.add(2);
  return c.count_ == 2 ? 0 : 1;
}
