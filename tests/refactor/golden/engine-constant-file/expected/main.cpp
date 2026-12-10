#include <cstdio>

#define DAY_IN_MACRO 86400

constexpr int kSecondsPerDay = 86400;

namespace clock {

// Seconds to days.
long days(long seconds) { return seconds / kSecondsPerDay; }

long hours(long seconds) { return seconds % kSecondsPerDay / 3600; }

long longer() { return 86400L; }

} // namespace clock

int main() {
  std::printf("%ld %ld %d\n", clock::days(200000), clock::hours(90000), kSecondsPerDay + DAY_IN_MACRO);
  return 0;
}
