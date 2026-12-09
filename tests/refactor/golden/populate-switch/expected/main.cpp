#include <cstdio>

enum class Color { Red, Green, Blue };

int main() {
  Color c = Color::Green;
  int n = 0;
  switch (c) {
  case Color::Green:
    n = 2;
    break;
  case Color::Red:
  case Color::Blue:
    break;
  }
  std::printf("%d\n", n);
  return 0;
}
