#include <cstdio>

int load() {
  std::FILE *f = std::fopen("config.ini", "r");
  if (!f) {
    std::printf("cannot open %s (%zu)\n", "config.ini", sizeof("config.ini"));
    return 1;
  }
  std::fclose(f);
  return 0;
}

int main() {
  std::printf("%s\n", "config.ini");
  return load();
}
