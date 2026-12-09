#include <cstdio>

#define GETTER(name)                                                                                                  \
  int get_##name() { return name##_value; }

static int width_value = 3;

GETTER(width)

int main() {
  std::printf("%d\n", get_width());
  return 0;
}
