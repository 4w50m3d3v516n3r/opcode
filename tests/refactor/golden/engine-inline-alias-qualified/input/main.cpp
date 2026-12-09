#include <cstdio>

namespace geo {
using Meters = double;

Meters half(Meters m) { return m / 2; }
} // namespace geo

int main() {
  geo::Meters m = geo::half(3.0);
  std::printf("%.1f\n", m);
  return 0;
}
