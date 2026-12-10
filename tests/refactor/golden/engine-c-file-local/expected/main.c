#include "api.h"

extern int shared;

int main(void) { return api_value() + shared - 4; }
