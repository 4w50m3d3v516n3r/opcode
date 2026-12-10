#pragma once

namespace units {

class Units;
/// Converts seconds.
int toMillis(const Units &self, int seconds);

class Units {
public:
  int twice(int seconds) const { return toMillis(*this, seconds) + toMillis(*this, seconds); }

  int factor = 1000;
  static int calls;
};

} // namespace units
