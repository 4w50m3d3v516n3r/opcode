#pragma once
#include <span>

namespace {{nameIdent}} {

// Arithmetic mean; 0 for an empty range.
double mean(std::span<const double> values);
// Median (average of the two middle values for even sizes); 0 if empty.
double median(std::span<const double> values);
// Population standard deviation; 0 if empty.
double stddev(std::span<const double> values);

}  // namespace {{nameIdent}}
