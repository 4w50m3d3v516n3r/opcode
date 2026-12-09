#include <cstdio>

class Buffer {
public:
  Buffer(const Buffer &) = default;
  Buffer(Buffer &&) = default;
  Buffer &operator=(const Buffer &) = default;
  Buffer &operator=(Buffer &&) = default;
  explicit Buffer(int size) : size_(size) {}
  int size() const { return size_; }

private:
  int size_;
};

int main() {
  Buffer b(4);
  Buffer c = b;
  std::printf("%d\n", c.size());
  return 0;
}
