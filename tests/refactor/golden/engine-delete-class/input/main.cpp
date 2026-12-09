#include <cstdio>

/*
 * A box nobody opens.
 */
template <typename T>
struct Unused {
  T value;
  T get() const { return value; }
};

int main() {
  std::printf("ok\n");
  return 0;
}
