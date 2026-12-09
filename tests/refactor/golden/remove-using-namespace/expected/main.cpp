#include <cstdio>
#include <string>
#include <vector>

int main() {
  std::vector<std::string> words{"a", "bc"};
  size_t n = 0;
  for (const std::string &w : words)
    n += w.size();
  printf("%zu\n", n);
  return 0;
}
