#include "box.h"

int main() {
  Box<int> b{7};
  return unbox(b) == b.get() ? 0 : 1;
}
