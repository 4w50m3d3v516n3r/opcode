#include "math.h"

static int calls;

int next(void) {
  ++calls;
  return 2;
}

int main(void) { return SQUARE(next()) - 4; }
