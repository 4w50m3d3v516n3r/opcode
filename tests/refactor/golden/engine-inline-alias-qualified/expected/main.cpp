#include <cstdio>

namespace geo {

double half(double m) { return m / 2; }
} // namespace geo

int main() {
  double m = geo::half(3.0);
  std::printf("%.1f\n", m);
  return 0;
}
