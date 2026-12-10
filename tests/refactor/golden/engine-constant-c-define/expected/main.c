#define MAX_RETRIES 5

int retries(int n) { return n > MAX_RETRIES ? MAX_RETRIES : n; }

int main(void) { return retries(7) - 5; }
