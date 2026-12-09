#include <cstdio>

#include "text.h"
#include "pad.h"

int main() {
  std::printf("%s %s\n", text::title("ab").c_str(), text::pad("c", 3).c_str());
  return 0;
}
