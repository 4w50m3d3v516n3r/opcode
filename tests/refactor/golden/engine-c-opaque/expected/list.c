#include "list.h"

#include <stdlib.h>

struct List {
  int *items;
  size_t size, capacity;
};

List *list_new(void) { return calloc(1, sizeof(List)); }

void list_push(List *l, int v) {
  if (l->size == l->capacity) {
    l->capacity = l->capacity ? l->capacity * 2 : 4;
    l->items = realloc(l->items, l->capacity * sizeof *l->items);
  }
  l->items[l->size++] = v;
}

size_t list_size(const List *l) { return l->size; }

void list_free(List *l) {
  free(l->items);
  free(l);
}
