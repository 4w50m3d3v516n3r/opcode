#include "units.h"

int Units::toMillis(int seconds) const { return seconds * 1000 / factor_; }
