#include <stdio.h>

struct Size {
  int width;
  int height;
};

static int area(struct Size size, int scale) { return size.width * size.height * scale; }

int main(void) {
  printf("%d\n", area((struct Size){2, 3}, 4));
  return 0;
}
