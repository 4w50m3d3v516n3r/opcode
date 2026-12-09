#include <cstdio>

struct Buffer {
  unsigned long size() const { return n; }
  unsigned long n = 4;
};

int main() {
  Buffer b;
  unsigned long s = b.size();
  std::printf("%lu\n", s);
  return 0;
}
