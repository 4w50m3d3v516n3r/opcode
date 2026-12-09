#include <string>

namespace text {
std::string pad(const std::string &s, char fill);
}
void show(const std::string &s);

int main() {
  show(text::pad("ab", '.'));
  return 0;
}
