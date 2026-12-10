int retries(int n) { return n > 5 ? 5 : n; }

int main(void) { return retries(7) - 5; }
