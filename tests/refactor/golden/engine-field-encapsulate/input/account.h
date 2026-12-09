#pragma once

#include <string>

class Account {
public:
  Account() : balance(0) {}
  /// What it holds, in cents.
  long balance;
  std::string owner;

  void deposit(long cents) { balance += cents; }
};
