void legacy_init() {}

int main() {
#if defined(OLD_PLATFORM)
  legacy_init();
#endif
  return 0;
}
