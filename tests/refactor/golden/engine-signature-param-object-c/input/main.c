#include <stdio.h>

static int area(int width, int height, int scale) { return width * height * scale; }

int main(void) {
  printf("%d\n", area(2, 3, 4));
  return 0;
}
