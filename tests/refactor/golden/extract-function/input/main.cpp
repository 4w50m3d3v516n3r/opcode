#include <cstdio>
#include <vector>

int main() {
  std::vector<int> v{1, 2, 3, 4};
  int sum = 0;
  for (unsigned i = 0; i < v.size(); ++i) {
    sum += v[i] * v[i];
  }
  std::printf("%d\n", sum);
  return 0;
}
