struct Shape {
  virtual ~Shape() = default;
  virtual int sides() const { return 0; }
};

int main() {
  Shape s;
  return s.sides();
}
