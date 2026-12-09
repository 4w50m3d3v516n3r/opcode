#include <cstdio>
#include <optional>

static std::optional<int> invalid(int x) {
  if (x < 0)
    return -1;
  return std::nullopt;
}

static int parse(int x) {
  if (auto extracted = invalid(x))
    return *extracted;
  int y = x * 2;
  return y + 1;
}

int main() {
  std::printf("%d %d\n", parse(-5), parse(5));
  return 0;
}
