struct Stats {
  int count;
};

int main(void) {
  struct Stats s = {0};
  s.count++;
  return s.count == 1 ? 0 : 1;
}
