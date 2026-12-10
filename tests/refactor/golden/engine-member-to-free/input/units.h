#pragma once

namespace units {

class Units {
public:
  /// Converts seconds.
  int toMillis(int seconds) const;
  int twice(int seconds) const { return toMillis(seconds) + this->toMillis(seconds); }

  int factor = 1000;
  static int calls;
};

} // namespace units
