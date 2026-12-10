#include <string.h>

int copy(char *to, const char *from) {
  char buf[64];
  strncpy(buf, from, 64);
  buf[64 - 1] = 0;
  strcpy(to, buf);
  return 64;
}

int main(void) {
  char out[80];
  return copy(out, "hi") == 64 ? 0 : 1;
}
