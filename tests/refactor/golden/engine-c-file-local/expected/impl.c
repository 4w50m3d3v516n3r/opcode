#include "api.h"

static int helper(int v);

static int counter = 0;
int shared = 1;

static int helper(int v) { return v * 2; }

int api_value(void) { return helper(++counter) + shared; }
