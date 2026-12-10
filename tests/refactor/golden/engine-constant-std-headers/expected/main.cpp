#include <string>
#include <vector>

constexpr int kWidth = 8;

std::string pad(const std::string &s) { return s + std::string(kWidth, ' '); }

int main() {
  std::vector<int> v(kWidth);
  return static_cast<int>(pad("x").size() + v.size()) - 17;
}
