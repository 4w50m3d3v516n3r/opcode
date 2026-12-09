#include "timer.h"

clock::Timer::Timer(int start) : t(start) {}

void clock::Timer::tick() { ++t; }

clock::Timer clock::start() { return Timer(0); }

void clock::report(const Timer &timer) { std::printf("%d\n", timer.t); }
