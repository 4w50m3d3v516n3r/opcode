struct Shape {
  virtual ~Shape() = default;
  virtual int sides(int n) const { return n; }
};

int main() {
  Shape s;
  return s.sides(0);
}
