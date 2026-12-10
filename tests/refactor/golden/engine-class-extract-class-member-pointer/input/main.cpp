struct Range {
  int lo = 0;
  int hi = 0;
};

int main() {
  int Range::*end = &Range::hi;
  Range r;
  return r.*end + r.lo;
}
