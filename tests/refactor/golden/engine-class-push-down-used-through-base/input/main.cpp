#include <cstdio>

#include "animal.h"

int main() {
  Dog d;
  Cat c;
  d.fetch();
  Animal &any = d;
  any.fetch();
  const Animal &a = c;
  std::printf("%s %s %d\n", d.sound().c_str(), a.sound().c_str(), d.fetched_);
  return 0;
}
