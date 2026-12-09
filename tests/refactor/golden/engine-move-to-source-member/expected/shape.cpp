#include "shape.h"

int perimeter(const Rect &r) { return 2 * (r.w + r.h); }

int Rect::area() const { return w * h; }
