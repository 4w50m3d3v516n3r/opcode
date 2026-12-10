struct Size {
  int w;
  int h;
};

int main() {
  Size s{3, 4};
  return s.w * s.h;
}
