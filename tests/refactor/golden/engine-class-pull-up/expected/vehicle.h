#pragma once

class Vehicle {
public:
  int wheels() const { return wheels_; }

protected:
  int wheels_ = 4;
public:
  void setId(int id) { id_ = id; }
  int id() const { return id_; }
protected:
  int id_ = 0;
};

class Truck : public Vehicle {
public:
  int load() const;

private:
  int load_ = 10;
};
