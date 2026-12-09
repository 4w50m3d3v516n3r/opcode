#include <cstdio>

static int announce() { return std::printf("registered\n"); }

static int registered = announce();

int main() { return 0; }
