#include <string.h>

enum { BUF_SIZE = 64 };

int copy(char *to, const char *from) {
  char buf[BUF_SIZE];
  strncpy(buf, from, BUF_SIZE);
  buf[BUF_SIZE - 1] = 0;
  strcpy(to, buf);
  return BUF_SIZE;
}

int main(void) {
  char out[80];
  return copy(out, "hi") == BUF_SIZE ? 0 : 1;
}
