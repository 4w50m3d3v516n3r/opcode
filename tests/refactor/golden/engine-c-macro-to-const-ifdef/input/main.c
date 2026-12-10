#include "config.h"

#if BUFFER > 128
static char big[BUFFER];
#endif

int main(void) { return (int)sizeof big - BUFFER; }
