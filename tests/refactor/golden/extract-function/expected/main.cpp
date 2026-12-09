#include <cstdio>
#include <vector>

void extracted(std::vector<int> &v, int &sum) {
  for (unsigned i = 0; i < v.size(); ++i) {
    sum += v[i] * v[i];
  }
}
int main() {
  std::vector<int> v{1, 2, 3, 4};
  int sum = 0;
  extracted(v, sum);
  std::printf("%d\n", sum);
  return 0;
}
