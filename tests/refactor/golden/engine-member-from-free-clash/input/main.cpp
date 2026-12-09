struct Rect {
  int w = 0, h = 0;
  int area() const { return w * h; }
};

int area(const Rect &r) { return r.w * r.h; }

int main() {
  Rect r{1, 2};
  return area(r);
}
