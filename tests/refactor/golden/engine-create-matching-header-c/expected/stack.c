#include "stack.h"

#include <stdio.h>

int depth(int n) { return n <= 0 ? 0 : 1 + depth(n - 1); }

void print_depth(int n) { printf("%d\n", depth(n)); }
