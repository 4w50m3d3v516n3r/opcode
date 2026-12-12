namespace geo {

int unit() { return 2; }

class Box {
public:
  Box();
  int side = 0;
};

static int count() {
  int n = unit();
  n += 1;
  return n;
}

Box::Box() {
  int n = count();
  side = n;
}

} // namespace geo

int main() { return geo::Box().side == 3 ? 0 : 1; }
