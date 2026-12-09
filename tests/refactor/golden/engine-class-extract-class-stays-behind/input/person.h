#pragma once

#include <string>

class Person {
public:
  std::string name;
  std::string street;
  std::string city;

  std::string address() const { return street + ", " + city; }
  std::string label() const;
};
