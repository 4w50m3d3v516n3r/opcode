#include <windows.h>

#include <immintrin.h>

static void step(int &total, int k) { total += 2 * k; }

int main() {
  int total = 0, k = 2;
  total += k;
  step(total, k);
  return total == 6 && GetTickCount() != 1 ? 0 : 1;
}
