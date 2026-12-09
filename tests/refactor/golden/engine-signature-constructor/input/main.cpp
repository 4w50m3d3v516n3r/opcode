struct P { P(int x) : x(x) {} int x; };
int main() { P p(2); return p.x - 2; }
