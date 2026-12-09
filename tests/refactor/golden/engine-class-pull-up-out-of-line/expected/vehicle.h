#pragma once

class Vehicle {
public:
  int wheels() const { return wheels_; }

protected:
  int wheels_ = 4;
public:
  int load() const;
protected:
  int load_ = 10;
};

class Truck : public Vehicle {
public:
  void setId(int id) { id_ = id; }
  int id() const { return id_; }

private:
  int id_ = 0;
};
