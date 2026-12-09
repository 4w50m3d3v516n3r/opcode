int make();

int main() {
  return sizeof(make()) == sizeof(int) ? 0 : 1;
}
