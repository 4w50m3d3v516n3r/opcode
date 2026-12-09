#include <string>

int main() {
  std::string s = "x";
  std::string *p = &s;
  if (p && p->size() > 0)
    return 0;
  return 1;
}
