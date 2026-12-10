#pragma once

#include <string>

class Account {
public:
  Account() : balance_(0) {}
  /// What it holds, in cents.
  long balance() const { return balance_; }
  void setBalance(long value) { balance_ = value; }
  std::string owner;

  void deposit(long cents) { balance_ += cents; }
private:
  long balance_;
};
