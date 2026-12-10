#include <stdio.h>
#include <string.h>

#include "limits.h"

static int users[MAX_USERS];

int main(void) {
  users[MAX_USERS - 1] = 1;
  printf("%s %zu %f\n", GREETING, sizeof GREETING, RATIO * 2);
  return users[0];
}
