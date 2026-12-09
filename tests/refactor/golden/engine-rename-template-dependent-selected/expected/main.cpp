#include <cstdio>

struct Job {
  int execute() const { return 7; }
};

template <class T> int call(const T &t) { return t.execute(); }

int main() {
  Job j;
  std::printf("%d %d\n", j.execute(), call(j));
  return 0;
}
