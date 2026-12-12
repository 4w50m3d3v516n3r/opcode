#define CALL(x) ::x

static int grow(int *fds, int capacity) { return fds[0] + capacity; }

int main() {
  int fds[2] = {1, 2};
  enum { DEFAULT_CAPACITY = 4 };
  int result = CALL(grow(fds, DEFAULT_CAPACITY));
  return result == 5 ? 0 : 1;
}
