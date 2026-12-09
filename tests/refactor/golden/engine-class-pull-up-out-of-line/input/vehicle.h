#pragma once

class Vehicle {
public:
  int wheels() const { return wheels_; }

protected:
  int wheels_ = 4;
};

class Truck : public Vehicle {
public:
  int load() const;
  void setId(int id) { id_ = id; }
  int id() const { return id_; }

private:
  int id_ = 0;
  int load_ = 10;
};
