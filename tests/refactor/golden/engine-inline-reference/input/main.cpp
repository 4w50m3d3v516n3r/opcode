#include <cstdio>
#include <vector>

int main() {
  std::vector<int> values = {1, 2, 3};
  std::vector<int> &v = values;
  v.push_back(4);
  std::printf("%zu\n", v.size());
  return 0;
}
