#include <cstdio>
#include <string>
#include <vector>

static void accumulate(const std::vector<int> &values, int &sum, int &count) {
  for (int v : values) {
    sum += v;
    ++count;
  }
}

int main() {
  std::vector<int> values = {3, 1, 4, 1, 5};
  std::string label = "sum";
  int sum = 0;
  int count = 0;
  accumulate(values, sum, count);
  std::printf("%s %d %d\n", label.c_str(), sum, count);
  return 0;
}
