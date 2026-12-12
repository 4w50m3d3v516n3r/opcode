namespace geo {

int unit() { return 2; }

class Box {
public:
  Box();
  int side = 0;
};

Box::Box() {
  int n = unit();
  n += 1;
  side = n;
}

} // namespace geo

int main() { return geo::Box().side == 3 ? 0 : 1; }
