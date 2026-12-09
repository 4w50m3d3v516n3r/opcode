#include <cstdio>

struct Counter {
  int total = 0;
  void add(int n) { total += n; }
};

int main() {
  Counter c;
  c.add(2);
  std::printf("%d\n", c.total);
  return 0;
}
