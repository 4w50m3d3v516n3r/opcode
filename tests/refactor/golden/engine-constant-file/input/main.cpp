#include <cstdio>

#define DAY_IN_MACRO 86400

namespace clock {

// Seconds to days.
long days(long seconds) { return seconds / 86400; }

long hours(long seconds) { return seconds % 86400 / 3600; }

long longer() { return 86400L; }

} // namespace clock

int main() {
  std::printf("%ld %ld %d\n", clock::days(200000), clock::hours(90000), 86400 + DAY_IN_MACRO);
  return 0;
}
