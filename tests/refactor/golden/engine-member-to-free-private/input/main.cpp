class Counter {
public:
  int next() { return ++count_; }

private:
  int count_ = 0;
};

int main() {
  Counter c;
  return c.next();
}
