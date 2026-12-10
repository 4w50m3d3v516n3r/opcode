#include "vehicle.h"

int main() {
  Truck t;
  t.setId(7);
  return t.id() + t.load() + t.wheels();
}
