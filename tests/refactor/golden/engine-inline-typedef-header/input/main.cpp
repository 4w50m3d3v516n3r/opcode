#include <cstdio>
#include <vector>

#include "types.h"

int main() {
  pixels w = width_of(3);
  std::vector<pixels> all{w, w};
  std::printf("%u %zu %zu\n", w, all.size(), sizeof(pixels));
  return 0;
}
