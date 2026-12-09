#include <cstdio>

struct Buffer {
  typedef unsigned long size_type;
  size_type size() const { return n; }
  size_type n = 4;
};

int main() {
  Buffer b;
  Buffer::size_type s = b.size();
  std::printf("%lu\n", s);
  return 0;
}
