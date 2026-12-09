struct Base {};

struct Derived : Base {
  explicit Derived(int v) : value(v) {}
  int value;
};

int main() { return Derived(3).value; }
