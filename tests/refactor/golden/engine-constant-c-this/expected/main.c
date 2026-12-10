#include <stdio.h>

static const double PI = 3.14159;

double area(double r) { return PI * r * r; }

double circumference(double r) { return 2 * 3.14159 * r; }

int main(void) {
  printf("%f %f\n", area(1), circumference(1));
  return 0;
}
