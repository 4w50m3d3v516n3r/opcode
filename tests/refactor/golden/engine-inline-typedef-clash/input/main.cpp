#include <cstdio>

namespace a {
struct Item {
  int v = 1;
};
typedef Item Thing;
} // namespace a

struct Item {
  int v = 2;
};

int main() {
  a::Thing t;
  std::printf("%d\n", t.v);
  return 0;
}
