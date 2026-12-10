#include <cstdio>

#include "account.h"

struct Savings : Account {
  void interest() { balance = balance + balance / 100; }
};

int main() {
  Account a;
  Account *p = &a;
  a.balance = 100;
  p->balance += 50;
  ++a.balance;
  a.balance -= 1 + 2;
  Savings s;
  s.interest();
  std::printf("%ld %ld\n", a.balance, p->balance * 2);
  return 0;
}
