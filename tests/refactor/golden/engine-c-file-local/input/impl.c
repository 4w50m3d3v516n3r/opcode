#include "api.h"

int helper(int v);

int counter = 0;
int shared = 1;

int helper(int v) { return v * 2; }

int api_value(void) { return helper(++counter) + shared; }
