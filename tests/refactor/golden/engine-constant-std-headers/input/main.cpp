#include <string>
#include <vector>

std::string pad(const std::string &s) { return s + std::string(8, ' '); }

int main() {
  std::vector<int> v(8);
  return static_cast<int>(pad("x").size() + v.size()) - 17;
}
