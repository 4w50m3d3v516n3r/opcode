#include <vector>

template <class T> using Vec = std::vector<T>;

int main() {
  Vec<int> v{1, 2};
  return static_cast<int>(v.size()) - 2;
}
