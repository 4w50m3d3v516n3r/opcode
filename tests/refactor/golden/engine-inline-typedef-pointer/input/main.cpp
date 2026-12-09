typedef int *IntPtr;

int main() {
  int v = 0;
  const IntPtr p = &v;
  return *p;
}
