#include "units.h"

namespace units {

int Units::calls = 0;

int toMillis(const Units &self, int seconds) {
  const Units &me = self;
  return seconds * self.factor + self.factor * 0 + me.factor * 0 + Units::calls;
}

} // namespace units
