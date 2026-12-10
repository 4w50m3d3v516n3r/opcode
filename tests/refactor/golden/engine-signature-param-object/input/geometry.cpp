#include "geometry.h"

#include <cstring>

namespace geo {

int label(const char *text, int x, int y, int size) {
  return static_cast<int>(std::strlen(text)) + x * y + size;
}

} // namespace geo
