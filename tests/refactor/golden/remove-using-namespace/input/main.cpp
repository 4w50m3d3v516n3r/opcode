#include <cstdio>
#include <string>
#include <vector>

using namespace std;

int main() {
  vector<string> words{"a", "bc"};
  size_t n = 0;
  for (const string &w : words)
    n += w.size();
  printf("%zu\n", n);
  return 0;
}
