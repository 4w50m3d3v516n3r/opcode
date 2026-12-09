#pragma once

#include <string>

struct Person {
  const std::string &getName() const { return name; }
  void setName(const std::string &value) { name = value; }
  int age = 0;
private:
  std::string name;
};
