#include "math.h"

int math::square(int v) { return v * v; }

namespace math {
int cube(int v) { return square(v) * v; }
} // namespace math
