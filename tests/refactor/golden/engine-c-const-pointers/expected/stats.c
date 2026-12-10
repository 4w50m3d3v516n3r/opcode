#include "stats.h"

int sum(const int *values, int n, int *calls) {
  int total = 0;
  for (int i = 0; i < n; ++i)
    total += values[i];
  ++*calls;
  return total;
}
