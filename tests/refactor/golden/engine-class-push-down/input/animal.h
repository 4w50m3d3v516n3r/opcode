#pragma once

#include <string>

class Animal {
public:
  virtual ~Animal() = default;
  virtual std::string sound() const { return "..."; }
  void fetch() { ++fetched_; }
  int fetched_ = 0;
};

class Dog : public Animal {
public:
  std::string sound() const override { return "woof"; }
};

class Cat : public Animal {};
