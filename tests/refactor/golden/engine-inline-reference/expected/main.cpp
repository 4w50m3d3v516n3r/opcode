#include <cstdio>
#include <vector>

int main() {
  std::vector<int> values = {1, 2, 3};
  values.push_back(4);
  std::printf("%zu\n", values.size());
  return 0;
}
