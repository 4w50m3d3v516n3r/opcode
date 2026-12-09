struct Shape {
  virtual ~Shape() = default;
  virtual void draw() {}
};

struct Circle : Shape {
  void draw() override {}
};

int main() {
  Circle c;
  (void)c;
  return 0;
}
