#include "math.h"

int math::square(int v) { return v * v; }

namespace geometry {
int cube(int v) { return math::square(v) * v; }
} // namespace geometry
