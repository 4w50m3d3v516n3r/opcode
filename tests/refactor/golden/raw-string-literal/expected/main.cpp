#include <cstdio>

int main() {
  const char *quote = R"(She said "hi"
	and left.)";
  std::printf("%s\n", quote);
  return 0;
}
