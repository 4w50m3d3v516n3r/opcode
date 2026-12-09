#include "person.h"

std::string Person::label() const { return name + " (" + home.city + ")"; }
