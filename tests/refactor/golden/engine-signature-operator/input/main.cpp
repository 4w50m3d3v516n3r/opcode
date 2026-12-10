struct V { int x; };
V operator+(V a, V b) { return {a.x + b.x}; }
int main() { V v = V{1} + V{2}; return v.x - 3; }
