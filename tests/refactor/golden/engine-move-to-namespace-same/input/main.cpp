#include "shape.h"

int geo::area(int w, int h) { return w * h; }

int main() { return geo::area(2, 3) - 6; }
