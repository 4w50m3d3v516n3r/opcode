#pragma once

#include <string>

class Address {
public:
  std::string street;
  std::string city;
  std::string address() const { return street + ", " + city; }
};

class Person {
public:
  std::string name;
  Address home;

  std::string label() const;
};
