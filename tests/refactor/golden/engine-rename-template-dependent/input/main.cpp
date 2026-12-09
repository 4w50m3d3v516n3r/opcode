#include <cstdio>

struct Job {
  int run() const { return 7; }
};

template <class T> int call(const T &t) { return t.run(); }

int main() {
  Job j;
  std::printf("%d %d\n", j.run(), call(j));
  return 0;
}
