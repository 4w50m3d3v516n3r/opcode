#include <cstdio>

struct Span {
  int from;
  int to;
};

int steps(Span span) {
  int n = 0;
  while (span.from < span.to) {
    ++span.from;
    ++n;
  }
  return n;
}

int main() {
  std::printf("%d\n", steps(Span{1, 4}));
  return 0;
}
