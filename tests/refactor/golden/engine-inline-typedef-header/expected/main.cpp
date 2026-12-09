#include <cstdio>
#include <vector>

#include "types.h"

int main() {
  std::uint32_t w = width_of(3);
  std::vector<std::uint32_t> all{w, w};
  std::printf("%u %zu %zu\n", w, all.size(), sizeof(std::uint32_t));
  return 0;
}
