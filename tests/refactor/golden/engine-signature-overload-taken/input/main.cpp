#include <cstddef>
#include <cstdio>

static void write(const char *s) { std::printf("%s\n", s); }
static void write(const char *s, std::size_t n) { std::printf("%.*s\n", static_cast<int>(n), s); }

int main() {
  write("all");
  write("first", 1);
  return 0;
}
