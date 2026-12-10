#include "counter.h"

void Counter::add(int n) { total_ += n; }
int Counter::get() const noexcept { return total_; }
