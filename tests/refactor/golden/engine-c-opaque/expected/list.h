#pragma once

#include <stddef.h>

/* A growable list of ints. */
typedef struct List List;

List *list_new(void);
void list_push(List *l, int v);
size_t list_size(const List *l);
void list_free(List *l);
