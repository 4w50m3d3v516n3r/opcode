#include <cstdio>

#include "account.h"

struct Savings : Account {
  void interest() { setBalance(balance() + balance() / 100); }
};

int main() {
  Account a;
  Account *p = &a;
  a.setBalance(100);
  p->setBalance(p->balance() + 50);
  a.setBalance(a.balance() + 1);
  a.setBalance(a.balance() - (1 + 2));
  Savings s;
  s.interest();
  std::printf("%ld %ld\n", a.balance(), p->balance() * 2);
  return 0;
}
