int kind(int v) {
  switch (v) {
  case 16:
    return 1;
  default:
    return v == 16;
  }
}

int main(void) { return kind(16) - 1; }
