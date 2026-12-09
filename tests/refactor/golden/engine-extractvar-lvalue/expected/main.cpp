#include <cstdio>
#include <map>
#include <string>

int main() {
  std::map<std::string, int> counts;
  std::string key = "a";
  auto &count = counts[key];
  count += 2;
  std::printf("%d\n", counts["a"]);
  return 0;
}
