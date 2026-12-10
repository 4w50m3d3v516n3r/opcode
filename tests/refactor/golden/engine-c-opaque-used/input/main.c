#include "list.h"

int main(void) {
  List *l = list_new();
  list_push(l, 1);
  list_push(l, 2);
  int n = (int)l->size;
  list_free(l);
  return n - 2;
}
