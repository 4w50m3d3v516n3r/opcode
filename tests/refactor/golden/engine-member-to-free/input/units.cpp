#include "units.h"

namespace units {

int Units::calls = 0;

int Units::toMillis(int seconds) const {
  const Units &me = *this;
  return seconds * factor + this->factor * 0 + me.factor * 0 + calls;
}

} // namespace units
