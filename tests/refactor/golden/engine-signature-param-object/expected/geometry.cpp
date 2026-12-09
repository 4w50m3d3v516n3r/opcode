#include "geometry.h"

#include <cstring>

namespace geo {

int label(const char *text, const LabelPlace &at) {
  return static_cast<int>(std::strlen(text)) + at.x * at.y + at.size;
}

} // namespace geo
