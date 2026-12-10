#include <cstdio>

constexpr char kConfigFile[] = "config.ini";

int load() {
  std::FILE *f = std::fopen(kConfigFile, "r");
  if (!f) {
    std::printf("cannot open %s (%zu)\n", kConfigFile, sizeof(kConfigFile));
    return 1;
  }
  std::fclose(f);
  return 0;
}

int main() {
  std::printf("%s\n", "config.ini");
  return load();
}
